import type { CategoryBody } from '../src/lib/api.js';
import { fieldError } from '../src/lib/errors.js';
import { roleAtLeast } from '../src/lib/api.js';
import { CategoryService } from './categories.js';
import { setting } from './context.js';
import { HttpError } from './http.js';
import { integerField, readImageUpload, type ImageUpload } from './images.js';
import { readSettings } from './repository/settings.js';
import type { RouteDefinition } from './routes.js';
import * as S from './schemas.js';

/**
 * Category management (#20): member routes for Moderators (`403 forbidden`
 * for everyone else). Audit summaries name the category by ID and short name
 * and list the changed field names (LOG-14).
 */

export const categoryRoutes: readonly RouteDefinition[] = [
  {
    method: 'GET',
    url: '/api/member/categories',
    auth: 'member',
    writesData: false,
    operationId: 'listManagedCategories',
    tag: 'categories',
    summary: 'List every category with its questions counted by status.',
    description: 'Moderators only.',
    schema: { response: { 200: S.ManagedCategoryList } },
    handler: (context, request) => new CategoryService(context, request.member!).list(),
  },
  {
    method: 'POST',
    url: '/api/member/categories',
    auth: 'member',
    writesData: true,
    operationId: 'createCategory',
    tag: 'categories',
    summary: 'Create a category.',
    description: 'Moderators only. Short names and names are unique ignoring case (`duplicate`).',
    schema: { body: S.CategoryCreateBody, response: { 201: S.CategoryResult } },
    handler: (context, request, reply) => {
      const category = new CategoryService(context, request.member!).create(request.body as CategoryBody);
      request.audit = { targetType: 'category', targetId: category.id, details: { shortName: category.shortName } };
      reply.code(201);
      return { category, notices: [] };
    },
  },
  {
    method: 'PUT',
    url: '/api/member/categories/:id',
    auth: 'member',
    writesData: true,
    operationId: 'replaceCategory',
    tag: 'categories',
    summary: "Replace a category's short name, name, description and priority.",
    description: 'Moderators only. A new short name breaks old `?category=` links.',
    schema: { params: S.CategoryIdParams, body: S.CategoryReplaceBody, response: { 200: S.CategoryResult } },
    handler: (context, request) => {
      const { version, ...body } = request.body as CategoryBody & { version: number };
      const { category, changed } = new CategoryService(context, request.member!).replace((request.params as { id: string }).id, version, body);
      request.audit = { targetType: 'category', targetId: category.id, details: { shortName: category.shortName, changed } };
      return { category, notices: [] };
    },
  },
  {
    method: 'POST',
    url: '/api/member/categories/:id/move-questions',
    auth: 'member',
    writesData: true,
    operationId: 'moveCategoryQuestions',
    tag: 'categories',
    summary: "Move every question of a category to another category.",
    description: 'Moderators only, at the version of the category the questions leave. Questions of every status move, each with a new version; saved results keep their category. The category can then be deleted.',
    schema: { params: S.CategoryIdParams, body: S.CategoryMoveBody, response: { 200: S.CategoryMoveResult } },
    handler: (context, request) => {
      const { targetCategoryId, version } = request.body as { targetCategoryId: string; version: number };
      const { source, target, moved, duplicates } = new CategoryService(context, request.member!).moveQuestions((request.params as { id: string }).id, version, targetCategoryId);
      request.audit = { targetType: 'category', targetId: source.id, details: { shortName: source.shortName, to: target.id, toShortName: target.shortName, moved } };
      const notices = duplicates ? [fieldError('targetCategoryId', 'duplicate', `${duplicates} moved questions have the same text as questions ${target.name} already had.`, { count: duplicates })] : [];
      return { source, target, moved, notices };
    },
  },
  {
    method: 'DELETE',
    url: '/api/member/categories/:id',
    auth: 'member',
    writesData: true,
    operationId: 'deleteCategory',
    tag: 'categories',
    summary: 'Delete a category without questions.',
    description: 'Moderators only. A category with questions of any status answers `409 category_not_empty`: move or delete them first.',
    schema: { params: S.CategoryIdParams, querystring: S.CategoryDeleteQuery, response: { 204: S.NoContent } },
    handler: (context, request, reply) => {
      const version = Number((request.query as { version: string }).version);
      const category = new CategoryService(context, request.member!).delete((request.params as { id: string }).id, version);
      request.audit = { targetType: 'category', targetId: category.id, details: { shortName: category.shortName } };
      reply.code(204);
      return null;
    },
  },
  {
    method: 'PUT',
    url: '/api/member/categories/:id/cover',
    auth: 'member',
    writesData: true,
    multipart: S.CoverUploadDocument,
    rateLimit: 'imageUploads',
    operationId: 'setCategoryCover',
    tag: 'categories',
    summary: "Set or replace a category's cover image, or change its alt text.",
    description: 'Moderators only. The image is checked by its contents (SEC-9: PNG, JPEG, WebP or GIF, never SVG; `415 image_rejected`, `413 file_too_large`); a replaced image is deleted.',
    schema: { params: S.CategoryIdParams, response: { 200: S.CategoryResult } },
    // The upload is read and checked before the data write, so a slow client never holds the write lock (BAK-8).
    prepare: (context, request) => {
      if (!roleAtLeast(request.member!.role, 'Moderator')) throw new HttpError(403, 'forbidden', 'Only Moderators manage categories.');
      const maxBytes = setting(context.config, readSettings(context.db), 'uploads.maxImageBytes').value;
      return readImageUpload(request, maxBytes, ['version', 'alt']);
    },
    handler: (context, request) => {
      const upload = request.prepared as ImageUpload;
      const version = integerField(upload.fields, 'version');
      const { category, changed, image } = new CategoryService(context, request.member!)
        .setCover((request.params as { id: string }).id, version, upload.image, upload.fields.alt ?? '');
      // LOG-14: the image's ID, type and size, never its alt text.
      request.audit = {
        targetType: 'category',
        targetId: category.id,
        details: { shortName: category.shortName, changed, ...(image ? { image: image.id, mimeType: image.mimeType, sizeBytes: image.sizeBytes } : {}) },
      };
      return { category, notices: [] };
    },
  },
  {
    method: 'PUT',
    url: '/api/member/featured-category',
    auth: 'member',
    writesData: true,
    operationId: 'setFeaturedCategory',
    tag: 'categories',
    summary: 'Feature a category on the home page, or none.',
    description: 'Moderators only (#109). With `null`, the home page features a different playable category each UTC day. An unknown category answers 404. `expectedCategoryId` is the category the Moderator saw featured (null for none): when it is no longer the featured one, nothing changes and the answer is `409 conflict`.',
    schema: { body: S.FeaturedCategoryBody, response: { 200: S.FeaturedCategoryResult } },
    handler: (context, request) => {
      const { categoryId, expectedCategoryId } = request.body as { categoryId: string | null; expectedCategoryId: string | null };
      const category = new CategoryService(context, request.member!).setFeatured(categoryId, expectedCategoryId);
      request.audit = category
        ? { targetType: 'category', targetId: category.id, details: { shortName: category.shortName, featured: true } }
        : { details: { featured: null } };
      return { categoryId: category?.id ?? null };
    },
  },
  {
    method: 'DELETE',
    url: '/api/member/categories/:id/cover',
    auth: 'member',
    writesData: true,
    operationId: 'removeCategoryCover',
    tag: 'categories',
    summary: "Remove a category's cover image.",
    description: 'Moderators only. The image and its file are deleted.',
    schema: { params: S.CategoryIdParams, querystring: S.CategoryDeleteQuery, response: { 200: S.CategoryResult } },
    handler: (context, request) => {
      const version = Number((request.query as { version: string }).version);
      const category = new CategoryService(context, request.member!).removeCover((request.params as { id: string }).id, version);
      request.audit = { targetType: 'category', targetId: category.id, details: { shortName: category.shortName } };
      return { category, notices: [] };
    },
  },
];
