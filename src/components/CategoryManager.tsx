import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { imageUrl, type CategoryBody, type ManagedCategory, type MemberQuestionStatus } from '../lib/api';
import { ApiError } from '../lib/client';
import { createCategory, deleteCategory, listManagedCategories, moveCategoryQuestions, removeCategoryCover, replaceCategory, setCategoryCover, setFeaturedCategory } from '../lib/playerApi';
import { categoryErrors, categoryLimits, errorsOf, imageAltError, imageFileError, imageLimits, IMAGE_TYPES, megabytes, moveTargetError } from '../lib/validation';
import { formatTranslation } from '../translations';
import { ConfirmDialog, Dialog } from './Dialog';
import { formErrors, noFormErrors, SelectField, TextAreaField, TextField } from './Field';
import { useI18n } from './I18n';
import { ArrowRightIcon, ImageIcon, PencilIcon, PlusIcon, StarIcon, TrashIcon } from './Icons';
import { useViewHeading } from './useViewHeading';

/**
 * `?page=categories` (#20): Moderators list the categories in the order
 * players see them, with their questions counted by status, and create, edit
 * and delete them. A category with questions cannot be deleted
 * (`409 category_not_empty`) until its questions are moved, all at once, to
 * another category (#47); changing a short name breaks old links, which the
 * edit dialog says.
 */

type ListState =
  | { status: 'loading' }
  | { status: 'error'; cause: unknown }
  | { status: 'ready'; items: ManagedCategory[] };

const statuses: MemberQuestionStatus[] = ['approved', 'pending', 'draft', 'rejected'];

interface CategoryDraft {
  shortName: string;
  name: string;
  description: string;
  priority: string;
}

function draftBody(draft: CategoryDraft): CategoryBody {
  const priority = draft.priority.trim() === '' ? Number.NaN : Number(draft.priority);
  return { shortName: draft.shortName, name: draft.name, description: draft.description, priority };
}

/** The create and edit dialog. */
function CategoryDialog({ category, onSaved, onClose }: {
  /** null for a new category. */
  category: ManagedCategory | null;
  onSaved(category: ManagedCategory, message: string): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [draft, setDraft] = useState<CategoryDraft>(() => (category
    ? { shortName: category.shortName, name: category.name, description: category.description, priority: String(category.priority) }
    : { shortName: '', name: '', description: '', priority: '50' }));
  const [errors, setErrors] = useState(noFormErrors);
  const [busy, setBusy] = useState(false);
  const change = (update: Partial<CategoryDraft>) => setDraft((current) => ({ ...current, ...update }));
  const linkChanges = category !== null && draft.shortName.trim() !== category.shortName;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const body = draftBody(draft);
    const problems = categoryErrors(body);
    setErrors(formErrors(problems, t));
    if (problems.length) return;
    setBusy(true);
    try {
      const result = category ? await replaceCategory(category.id, category.version, body) : await createCategory(body);
      onSaved(result.category, category ? t.categories.saved : t.categories.created);
    } catch (cause) {
      setErrors(formErrors(cause, t));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={category ? formatTranslation(t.categories.editTitle, { name: category.name }) : t.categories.newTitle}
      eyebrow={t.categories.eyebrow}
      onClose={() => { if (!busy) onClose(); }}
      footer={(
        <>
          <button className="button button-primary" type="submit" form={id} disabled={busy}>{busy ? t.authoring.saving : t.categories.save}</button>
          <button className="button button-secondary" type="button" disabled={busy} onClick={onClose}>{t.common.cancel}</button>
        </>
      )}
    >
      {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
      <form id={id} className="stack-form" noValidate onSubmit={(event) => void submit(event)}>
        <TextField label={t.fields.name} value={draft.name} lang="en" onChange={(event) => change({ name: event.target.value })} required error={errors.fields.name} />
        <TextField
          label={t.fields.shortName}
          value={draft.shortName}
          autoCapitalize="none"
          onChange={(event) => change({ shortName: event.target.value })}
          required
          help={t.categories.shortNameHelp}
          error={errors.fields.shortName}
        />
        {linkChanges && <p className="admin-notice" role="status">{formatTranslation(t.categories.shortNameWarning, { old: category.shortName })}</p>}
        <TextAreaField label={t.fields.description} value={draft.description} rows={3} lang="en" onChange={(event) => change({ description: event.target.value })} required error={errors.fields.description} />
        <TextField
          label={t.fields.priority}
          type="number"
          inputMode="numeric"
          min={categoryLimits.priority.min}
          max={categoryLimits.priority.max}
          step={1}
          value={draft.priority}
          onChange={(event) => change({ priority: event.target.value })}
          required
          help={t.categories.priorityHelp}
          error={errors.fields.priority}
        />
      </form>
    </Dialog>
  );
}

/**
 * A category's cover image (#107): choose a PNG, JPEG, WebP or GIF and
 * describe it in the required alt text. The dialog shows the current cover,
 * served by the app; a chosen file is not previewed, since the CSP allows
 * images only from the app itself (SEC-1). With a cover already set, the alt
 * text can change on its own, and the cover can be removed.
 */
function CoverDialog({ category, maxImageBytes, onSaved, onClose }: {
  category: ManagedCategory;
  maxImageBytes: number;
  onSaved(message: string): void;
  onClose(): void;
}) {
  const { t, number } = useI18n();
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState(category.cover?.alt ?? '');
  const [errors, setErrors] = useState(noFormErrors);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    // FE-6: the server's own checks first; it checks the file's contents again.
    const problems = errorsOf(
      file ? imageFileError(file, maxImageBytes) : category.cover ? null : imageFileError({ size: 0, type: '' }, maxImageBytes),
      imageAltError(alt),
    );
    setErrors(formErrors(problems, t));
    if (problems.length) return;
    setBusy(true);
    try {
      await setCategoryCover(category.id, category.version, file, alt);
      onSaved(t.categories.coverSaved);
    } catch (cause) {
      setErrors(formErrors(cause, t));
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await removeCategoryCover(category.id, category.version);
      onSaved(t.categories.coverRemoved);
    } catch (cause) {
      setConfirmRemove(false);
      setErrors(formErrors(cause, t));
      setBusy(false);
    }
  }

  // The confirmation replaces the form, so opening it forgets the chosen file: a file no longer shown must never be uploaded.
  if (confirmRemove) {
    return (
      <ConfirmDialog
        title={formatTranslation(t.categories.removeCoverTitle, { name: category.name })}
        description={t.categories.removeCoverText}
        confirmLabel={t.categories.removeCover}
        danger
        busy={busy}
        onConfirm={() => void remove()}
        onCancel={() => setConfirmRemove(false)}
      />
    );
  }

  return (
    <Dialog
      title={formatTranslation(t.categories.coverTitle, { name: category.name })}
      eyebrow={t.categories.eyebrow}
      onClose={() => { if (!busy) onClose(); }}
      footer={(
        <>
          <button className="button button-primary" type="submit" form={id} disabled={busy}>{busy ? t.authoring.saving : t.categories.saveCover}</button>
          {category.cover && (
            <button className="button button-danger" type="button" disabled={busy} onClick={() => { setFile(null); setConfirmRemove(true); }}>{t.categories.removeCover}</button>
          )}
          <button className="button button-secondary" type="button" disabled={busy} onClick={onClose}>{t.common.cancel}</button>
        </>
      )}
    >
      {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
      <form id={id} className="stack-form" noValidate onSubmit={(event) => void submit(event)}>
        <TextField
          label={t.fields.image}
          type="file"
          accept={IMAGE_TYPES.join(',')}
          required={!category.cover}
          help={formatTranslation(category.cover ? t.categories.coverReplaceHelp : t.categories.coverHelp, { size: number(megabytes(maxImageBytes)) })}
          error={errors.fields.image}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
        <TextAreaField
          label={t.fields.alt}
          value={alt}
          rows={2}
          lang="en"
          maxLength={imageLimits.alt.max * 2}
          required
          help={t.categories.altHelp}
          error={errors.fields.alt}
          onChange={(event) => setAlt(event.target.value)}
        />
        {category.cover ? (
          <figure className="cover-preview">
            <img src={imageUrl(category.cover.imageId)} alt={category.cover.alt} lang="en" />
            <figcaption>{t.categories.coverCurrent}</figcaption>
          </figure>
        ) : <p className="empty-note">{t.categories.noCover}</p>}
      </form>
    </Dialog>
  );
}

const questionTotal = (category: ManagedCategory) => statuses.reduce((sum, status) => sum + category.questionCounts[status], 0);

/** Moves every question of `category` to another category (#47). */
function MoveDialog({ category, categories, onMoved, onClose }: {
  category: ManagedCategory;
  categories: ManagedCategory[];
  onMoved(message: string, notice: string): void;
  onClose(): void;
}) {
  const { t, number } = useI18n();
  const id = useId();
  const [targetId, setTargetId] = useState('');
  const [errors, setErrors] = useState(noFormErrors);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    // FE-6: the server's own check first.
    const problems = errorsOf(moveTargetError(category.id, targetId));
    setErrors(formErrors(problems, t));
    if (problems.length) return;
    setBusy(true);
    try {
      const result = await moveCategoryQuestions(category.id, category.version, targetId);
      const duplicates = result.notices.find((notice) => notice.code === 'duplicate');
      onMoved(
        formatTranslation(t.categories.moved, { count: number(result.moved), name: result.target.name }),
        duplicates ? formatTranslation(t.categories.movedDuplicates, { count: number(Number(duplicates.params?.count ?? 0)), name: result.target.name }) : '',
      );
    } catch (cause) {
      setErrors(formErrors(cause, t));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={formatTranslation(t.categories.moveTitle, { name: category.name })}
      eyebrow={t.categories.eyebrow}
      description={formatTranslation(t.categories.moveText, { count: number(questionTotal(category)) })}
      onClose={() => { if (!busy) onClose(); }}
      footer={(
        <>
          <button className="button button-primary" type="submit" form={id} disabled={busy}>{t.categories.move}</button>
          <button className="button button-secondary" type="button" disabled={busy} onClick={onClose}>{t.common.cancel}</button>
        </>
      )}
    >
      {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
      <form id={id} className="stack-form" noValidate onSubmit={(event) => void submit(event)}>
        <SelectField label={t.fields.targetCategoryId} value={targetId} required onChange={(event) => setTargetId(event.target.value)} error={errors.fields.targetCategoryId}>
          <option value="">{t.categories.chooseTarget}</option>
          {categories.filter((other) => other.id !== category.id).map((other) => <option key={other.id} value={other.id} lang="en">{other.name}</option>)}
        </SelectField>
      </form>
    </Dialog>
  );
}

export function CategoryManager({ maxImageBytes, onChanged }: {
  /** `uploads.maxImageBytes` (#107). */
  maxImageBytes: number;
  /** After every change, so the game's category list follows. */
  onChanged(): void;
}) {
  const { t, error, number } = useI18n();
  const heading = useViewHeading('categories-manager');
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [editing, setEditing] = useState<ManagedCategory | 'new' | null>(null);
  const [deleting, setDeleting] = useState<ManagedCategory | null>(null);
  const [moving, setMoving] = useState<ManagedCategory | null>(null);
  const [covering, setCovering] = useState<ManagedCategory | null>(null);
  /** A category whose delete was refused because it has questions: the error offers to move them (#47). */
  const [refused, setRefused] = useState<ManagedCategory | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');

  const load = useCallback(async () => {
    try {
      setList({ status: 'ready', items: await listManagedCategories() });
    } catch (cause) {
      setList({ status: 'error', cause });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function done(text: string, noticeText = '') {
    setMessage(text);
    setNotice(noticeText);
    setActionError('');
    setRefused(null);
    onChanged();
    void load();
  }

  /** #109: features the category on the home page, or stops featuring it (the daily rotation comes back). No dialog: it is undone the same way. */
  async function toggleFeatured(category: ManagedCategory) {
    setBusy(true);
    setMessage(''); setNotice(''); setActionError(''); setRefused(null);
    try {
      await setFeaturedCategory(category.featured ? null : category.id, (list.status === 'ready' ? list.items.find((entry) => entry.featured)?.id : null) ?? null);
      done(
        category.featured ? t.categories.unfeaturedSaved : formatTranslation(t.categories.featuredSaved, { name: category.name }),
        !category.featured && category.questionCounts.approved === 0 ? t.categories.featuredEmpty : '',
      );
    } catch (cause) {
      setActionError(error(cause));
      void load();
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    try {
      await deleteCategory(deleting.id, deleting.version);
      setDeleting(null);
      done(t.categories.deleted);
    } catch (cause) {
      setRefused(cause instanceof ApiError && cause.code === 'category_not_empty' ? deleting : null);
      setDeleting(null);
      setMessage('');
      setNotice('');
      setActionError(error(cause));
      void load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="player-section" aria-labelledby="categories-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">{t.categories.eyebrow}</p>
          <h1 id="categories-title" ref={heading} tabIndex={-1}>{t.categories.title}</h1>
        </div>
        <button
          className="button button-primary button-with-icon"
          type="button"
          aria-haspopup="dialog"
          aria-expanded={editing === 'new'}
          onClick={() => { setMessage(''); setNotice(''); setActionError(''); setRefused(null); setEditing('new'); }}
        >
          <PlusIcon />{t.categories.newCategory}
        </button>
      </div>
      <p className="workshop-intro">{t.categories.text}</p>
      <div role="status" className="workshop-status">
        {message && <p className="success-note">{message}</p>}
        {notice && <p className="admin-notice">{notice}</p>}
      </div>
      {actionError && (
        <div className="action-error">
          <p className="error-note" role="alert">{actionError}</p>
          {refused && (
            <button
              className="button button-secondary button-with-icon"
              type="button"
              aria-haspopup="dialog"
              aria-expanded={moving?.id === refused.id}
              onClick={() => setMoving(refused)}
            >
              <ArrowRightIcon />{t.categories.move}
            </button>
          )}
        </div>
      )}
      {list.status === 'loading' && <p className="loading-note" role="status">{t.common.loading}</p>}
      {list.status === 'error' && (
        <div role="alert">
          <p className="error-note">{error(list.cause)}</p>
          <button className="button button-secondary" type="button" onClick={() => void load()}>{t.common.retry}</button>
        </div>
      )}
      {list.status === 'ready' && (list.items.length === 0 ? (
        <p className="empty-note">{t.categories.empty}</p>
      ) : (
        <ol className="question-list">
          {list.items.map((category) => (
            <li key={category.id}>
              <article className="question-card" aria-labelledby={`category-${category.id}`}>
                <div className="question-card-meta">
                  <span>{formatTranslation(t.categories.meta, { code: category.shortName, priority: number(category.priority) })}</span>
                  {category.featured && <span className="category-featured"><StarIcon />{t.categories.featuredBadge}</span>}
                </div>
                <h2 id={`category-${category.id}`} className="question-card-prompt" lang="en">{category.name}</h2>
                {category.cover && <img className="category-cover-thumb" src={imageUrl(category.cover.imageId)} alt={category.cover.alt} lang="en" loading="lazy" />}
                <p className="category-description" lang="en">{category.description}</p>
                <dl className="category-counts" aria-label={t.categories.countsLabel}>
                  {statuses.map((status) => (
                    <div key={status}><dt>{t.authoring.statuses[status]}</dt><dd>{number(category.questionCounts[status])}</dd></div>
                  ))}
                </dl>
                <div className="form-actions" role="group" aria-label={formatTranslation(t.categories.actionsLabel, { name: category.name })}>
                  <button
                    className="button button-secondary button-with-icon"
                    type="button"
                    aria-haspopup="dialog"
                    aria-expanded={editing !== 'new' && editing?.id === category.id}
                    onClick={() => { setMessage(''); setNotice(''); setActionError(''); setRefused(null); setEditing(category); }}
                  >
                    <PencilIcon />{t.authoring.actions.edit}
                  </button>
                  <button
                    className="button button-secondary button-with-icon"
                    type="button"
                    aria-haspopup="dialog"
                    aria-expanded={covering?.id === category.id}
                    onClick={() => { setMessage(''); setNotice(''); setActionError(''); setRefused(null); setCovering(category); }}
                  >
                    <ImageIcon />{t.categories.cover}
                  </button>
                  <button
                    className="button button-secondary button-with-icon"
                    type="button"
                    disabled={busy}
                    onClick={() => void toggleFeatured(category)}
                  >
                    <StarIcon />{category.featured ? t.categories.unfeature : t.categories.feature}
                  </button>
                  {questionTotal(category) > 0 && list.items.length > 1 && (
                    <button
                      className="button button-secondary button-with-icon"
                      type="button"
                      aria-haspopup="dialog"
                      aria-expanded={moving?.id === category.id}
                      onClick={() => { setMessage(''); setNotice(''); setActionError(''); setRefused(null); setMoving(category); }}
                    >
                      <ArrowRightIcon />{t.categories.move}
                    </button>
                  )}
                  <button
                    className="button button-danger button-with-icon"
                    type="button"
                    aria-haspopup="dialog"
                    aria-expanded={deleting?.id === category.id}
                    onClick={() => { setMessage(''); setNotice(''); setActionError(''); setRefused(null); setDeleting(category); }}
                  >
                    <TrashIcon />{t.authoring.actions.delete}
                  </button>
                </div>
              </article>
            </li>
          ))}
        </ol>
      ))}
      {editing !== null && (
        <CategoryDialog
          category={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(_category, text) => { setEditing(null); done(text); }}
        />
      )}
      {covering && (
        <CoverDialog
          category={covering}
          maxImageBytes={maxImageBytes}
          onClose={() => setCovering(null)}
          onSaved={(text) => { setCovering(null); done(text); }}
        />
      )}
      {moving && list.status === 'ready' && (
        <MoveDialog
          // The latest copy: its version and counts may have changed since the delete was refused.
          category={list.items.find((item) => item.id === moving.id) ?? moving}
          categories={list.items}
          onClose={() => setMoving(null)}
          onMoved={(text, noticeText) => { setMoving(null); done(text, noticeText); }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={formatTranslation(t.categories.deleteTitle, { name: deleting.name })}
          description={t.categories.deleteText}
          confirmLabel={t.categories.deleteConfirm}
          danger
          busy={busy}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleting(null)}
        />
      )}
    </section>
  );
}
