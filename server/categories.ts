import type { ManagedCategory, MemberSession } from '../src/lib/api.js';
import { isUuidV4, roleAtLeast } from '../src/lib/api.js';
import { fieldError } from '../src/lib/errors.js';
import { categoryErrors, imageAltError, moveTargetError, normalizeCategory, sameText, type CategoryInput, type ImageType } from '../src/lib/validation.js';
import type { AppContext } from './context.js';
import { HttpError } from './http.js';
import { removeImageFile, uploadsDir, writeImageFile, type StoredImage } from './images.js';
import * as repo from './repository/categories.js';
import { deleteImage, getImage, insertImage } from './repository/images.js';

/**
 * Category management (#20): Moderators list, create, replace and delete
 * categories. Every change carries the category's `version` (`409 conflict`
 * when it has changed); a category with questions cannot be deleted
 * (`409 category_not_empty`), so no question is ever orphaned.
 */

const noCounts = { draft: 0, pending: 0, approved: 0, rejected: 0 };

function notFound(): never {
  throw new HttpError(404, 'not_found', 'No such category.');
}

function conflict(): never {
  throw new HttpError(409, 'conflict', 'The category has changed since it was read. Reload it and try again.');
}

export interface CategoryChange {
  category: ManagedCategory;
  /** The names of the fields that changed, for the audit summary (LOG-14). */
  changed: string[];
}

export interface QuestionMove {
  source: ManagedCategory;
  target: ManagedCategory;
  moved: number;
  /** How many moved questions have the same text as a question the target already had (a notice, API-2). */
  duplicates: number;
}

export class CategoryService {
  constructor(private readonly context: AppContext, private readonly member: MemberSession, private readonly now: () => Date = () => new Date()) {
    if (!roleAtLeast(member.role, 'Moderator')) throw new HttpError(403, 'forbidden', 'Only Moderators manage categories.');
  }

  private get db() {
    return this.context.db;
  }

  private managed(category: repo.Category, counts = repo.categoryStatusCounts(this.db)): ManagedCategory {
    const { id, shortName, name, description, priority, cover, featured, version, createdAt, updatedAt } = category;
    return { id, shortName, name, description, priority, cover, featured, version, createdAt, updatedAt, questionCounts: counts.get(id) ?? { ...noCounts } };
  }

  private existing(id: string): repo.Category {
    const category = isUuidV4(id) ? repo.getCategory(this.db, id.toLowerCase()) : null;
    if (!category) notFound();
    return category;
  }

  /** The checked, normalized input; a short name or name another category uses is a `duplicate` field error. */
  private checked(input: CategoryInput, exceptId: string | null): CategoryInput {
    const problems = categoryErrors(input);
    const normalized = normalizeCategory(input);
    if (!problems.length) {
      for (const field of repo.categoryConflicts(this.db, normalized, exceptId)) {
        problems.push(fieldError(field, 'duplicate', field === 'shortName' ? 'Another category already has this short name.' : 'Another category already has this name.'));
      }
    }
    if (problems.length) throw new HttpError(400, 'validation_failed', 'The category is not valid.', { fields: problems });
    return normalized;
  }

  /** Every category in display order, with its questions counted by status. */
  list(): ManagedCategory[] {
    const counts = repo.categoryStatusCounts(this.db);
    return repo.listCategories(this.db).map((category) => this.managed(category, counts));
  }

  create(input: CategoryInput): ManagedCategory {
    return this.managed(repo.insertCategory(this.db, this.checked(input, null), this.now()));
  }

  replace(id: string, version: number, input: CategoryInput): CategoryChange {
    const current = this.existing(id);
    if (current.version !== version) conflict();
    const normalized = this.checked(input, current.id);
    if (!repo.updateCategory(this.db, current.id, version, normalized, this.now())) conflict();
    const changed = (['shortName', 'name', 'description', 'priority'] as const).filter((field) => current[field] !== normalized[field]);
    return { category: this.managed(repo.getCategory(this.db, current.id)!), changed };
  }

  /**
   * Moves every question of a category, any status, to another one (#47), at
   * the source's `version`. The target must exist and differ (`targetCategoryId`
   * `required` or `not_allowed`). Moving none is fine.
   */
  moveQuestions(id: string, version: number, targetId: string): QuestionMove {
    const source = this.existing(id);
    if (source.version !== version) conflict();
    const problem = moveTargetError(source.id, targetId);
    const target = problem ? null : isUuidV4(targetId.trim()) ? repo.getCategory(this.db, targetId.trim().toLowerCase()) : null;
    if (problem || !target) {
      throw new HttpError(400, 'validation_failed', 'Choose another existing category.', {
        fields: [problem ?? fieldError('targetCategoryId', 'not_allowed', 'Choose an existing category.')],
      });
    }
    const existing = repo.categoryPrompts(this.db, target.id);
    const moving = repo.categoryPrompts(this.db, source.id);
    const duplicates = moving.filter((prompt) => existing.some((other) => sameText(other, prompt))).length;
    const moved = this.db.transaction(() => repo.moveCategoryQuestions(this.db, source.id, target.id, this.member.id, this.now()));
    const counts = repo.categoryStatusCounts(this.db);
    return { source: this.managed(repo.getCategory(this.db, source.id)!, counts), target: this.managed(repo.getCategory(this.db, target.id)!, counts), moved, duplicates };
  }

  delete(id: string, version: number): repo.Category {
    const current = this.existing(id);
    if (current.version !== version) conflict();
    const count = repo.categoryQuestionCount(this.db, current.id);
    if (count > 0) throw new HttpError(409, 'category_not_empty', 'The category still has questions. Move or delete them first.', { params: { count } });
    const oldImage = current.cover ? getImage(this.db, current.cover.imageId) : null;
    const deleted = this.db.transaction(() => {
      if (!repo.deleteCategory(this.db, current.id, version)) return false;
      if (oldImage) deleteImage(this.db, oldImage.id);
      return true;
    });
    if (!deleted) conflict();
    // The file of a removed upload goes after the commit (BAK-8).
    if (oldImage) removeImageFile(uploadsDir(this.context), oldImage.fileName);
    return current;
  }

  /**
   * Sets a category's cover image and alt text (#107), at its `version`. A new
   * image replaces the old one, which is deleted; without a new image, only
   * the alt text of the current cover changes (`image` `required` when there
   * is none). The new file is written first, then the database changes, then
   * the old file goes (BAK-8).
   */
  setCover(id: string, version: number, image: { data: Buffer; mimeType: ImageType } | null, alt: string): CategoryChange & { image: StoredImage | null } {
    const current = this.existing(id);
    if (current.version !== version) conflict();
    const problems = [imageAltError(alt), image || current.cover ? null : fieldError('image', 'required', 'Choose an image.')].filter((problem) => problem !== null);
    if (problems.length) throw new HttpError(400, 'validation_failed', 'The cover image is not valid.', { fields: problems });
    const trimmedAlt = alt.trim();
    const dir = uploadsDir(this.context);
    const stored = image ? writeImageFile(dir, image.data, image.mimeType) : null;
    const oldImage = stored && current.cover ? getImage(this.db, current.cover.imageId) : null;
    try {
      const saved = this.db.transaction(() => {
        if (stored) insertImage(this.db, stored, this.now());
        if (!repo.setCategoryCover(this.db, current.id, version, { imageId: stored?.id ?? current.cover!.imageId, alt: trimmedAlt }, this.now())) return false;
        if (oldImage) deleteImage(this.db, oldImage.id);
        return true;
      });
      if (!saved) conflict();
    } catch (error) {
      if (stored) removeImageFile(dir, stored.fileName);
      throw error;
    }
    if (oldImage) removeImageFile(dir, oldImage.fileName);
    const changed = [...(stored ? ['image'] : []), ...(current.cover?.alt !== trimmedAlt ? ['alt'] : [])];
    return { category: this.managed(repo.getCategory(this.db, current.id)!), changed, image: stored };
  }

  /** Removes a category's cover image (#107), at its `version`; the image and its file are deleted. */
  /**
   * #109: features a category on the home page, or none (`null`), which
   * brings back the daily rotation. A category without approved questions
   * can be chosen; the home page skips it until it has some.
   */
  /**
   * Features a category, or none (#109). `expectedCategoryId` is the one the
   * Moderator saw featured: when another Moderator changed it since, nothing
   * changes and the answer is `409 conflict`, so a stale page cannot undo
   * their choice. Categories keep their `version`.
   */
  setFeatured(categoryId: string | null, expectedCategoryId: string | null): repo.Category | null {
    const category = categoryId === null ? null : this.existing(categoryId);
    if (repo.featuredCategoryId(this.db) !== (expectedCategoryId?.toLowerCase() ?? null)) {
      throw new HttpError(409, 'conflict', 'Another Moderator changed the featured category. Reload the categories and try again.');
    }
    repo.setFeaturedCategory(this.db, category?.id ?? null, this.now());
    return category;
  }

  removeCover(id: string, version: number): ManagedCategory {
    const current = this.existing(id);
    if (current.version !== version) conflict();
    if (!current.cover) return this.managed(current);
    const oldImage = getImage(this.db, current.cover.imageId);
    const removed = this.db.transaction(() => {
      if (!repo.setCategoryCover(this.db, current.id, version, null, this.now())) return false;
      if (oldImage) deleteImage(this.db, oldImage.id);
      return true;
    });
    if (!removed) conflict();
    if (oldImage) removeImageFile(uploadsDir(this.context), oldImage.fileName);
    return this.managed(repo.getCategory(this.db, current.id)!);
  }
}
