import { type FormEvent, type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react';
import { ConfirmDialog, Dialog } from '../components/Dialog';
import { formErrors, noFormErrors, TextField } from '../components/Field';
import { PencilIcon, PlusIcon, TrashIcon } from '../components/Icons';
import { seasonErrors } from '../lib/validation';
import { formatTranslation } from '../translations';
import { createSeason, deleteSeason, listSeasons, replaceSeason, type AdminSeason, type SeasonInput } from './api';
import { useAdminI18n } from './context';

/** An ISO time as a `datetime-local` value in the browser's time zone. */
function localValue(iso: string) {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A `datetime-local` value, read in the browser's time zone, as ISO 8601; empty when it is not a time. */
function isoValue(local: string) {
  const time = local ? new Date(local).getTime() : Number.NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : local;
}

/** The browser's time zone, which the season fields use. */
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function SeasonDialog({ season, returnFocusRef, onClose, onSaved }: {
  season: AdminSeason | null;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose(): void;
  onSaved(saved: AdminSeason): void;
}) {
  const { t, a } = useAdminI18n();
  const [errors, setErrors] = useState(noFormErrors);
  const [busy, setBusy] = useState(false);
  const started = season !== null && season.status !== 'upcoming';
  const finished = season?.status === 'finished';

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const input: SeasonInput = {
      name: String(data.get('name')),
      startsAt: isoValue(String(data.get('startsAt'))),
      endsAt: isoValue(String(data.get('endsAt'))),
    };
    const problems = seasonErrors(input);
    setErrors(formErrors(problems, t));
    if (problems.length) return;
    setBusy(true);
    try {
      onSaved((season ? await replaceSeason(season.id, season.version, input) : await createSeason(input)).season);
    } catch (cause) {
      setErrors(formErrors(cause, t));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={season ? formatTranslation(a.seasons.editTitle, { name: season.name }) : a.seasons.addTitle}
      eyebrow={a.seasons.title}
      onClose={onClose}
      returnFocusRef={returnFocusRef}
    >
      {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
      {started && <p className="admin-notice">{finished ? a.seasons.finishedNote : a.seasons.runningNote}</p>}
      <form className="stack-form" noValidate onSubmit={(event) => void save(event)}>
        <TextField label={a.seasons.name} name="name" defaultValue={season?.name ?? ''} required maxLength={80} error={errors.fields.name} />
        {started ? (
          <>
            <input type="hidden" name="startsAt" value={localValue(season.startsAt)} />
            <TextField label={a.seasons.startsAt} type="datetime-local" defaultValue={localValue(season.startsAt)} readOnly error={errors.fields.startsAt} />
          </>
        ) : (
          <TextField label={a.seasons.startsAt} name="startsAt" type="datetime-local" defaultValue={season ? localValue(season.startsAt) : ''} required error={errors.fields.startsAt} />
        )}
        {finished ? (
          <>
            <input type="hidden" name="endsAt" value={localValue(season.endsAt)} />
            <TextField label={a.seasons.endsAt} type="datetime-local" defaultValue={localValue(season.endsAt)} readOnly error={errors.fields.endsAt} />
          </>
        ) : (
          <TextField
            label={a.seasons.endsAt}
            name="endsAt"
            type="datetime-local"
            defaultValue={season ? localValue(season.endsAt) : ''}
            required
            error={errors.fields.endsAt}
            help={formatTranslation(a.seasons.zone, { zone: browserZone() })}
          />
        )}
        <div className="form-actions"><button className="button button-primary" type="submit" disabled={busy}>{a.seasons.save}</button></div>
      </form>
    </Dialog>
  );
}

/**
 * The Admin's ranked seasons (#111), in the Settings tab: plan seasons that
 * never overlap, rename any, move a running one's end, delete one that has
 * not started. A finished season keeps its Hall of Fame.
 */
export function SeasonsPanel() {
  const { t, a, dateTime } = useAdminI18n();
  const id = useId();
  const [seasons, setSeasons] = useState<AdminSeason[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [status, setStatus] = useState('');
  const [editing, setEditing] = useState<AdminSeason | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AdminSeason | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [busy, setBusy] = useState(false);
  const opener = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    try {
      setSeasons(await listSeasons());
      setLoadError('');
    } catch (cause) {
      setLoadError(formErrors(cause, t).form ?? '');
    }
  }, [t]);
  useEffect(() => { void load(); }, [load]);

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    setDeleteError('');
    try {
      await deleteSeason(deleting.id, deleting.version);
      setStatus(formatTranslation(a.seasons.deleted, { name: deleting.name }));
      setDeleting(null);
      await load();
    } catch (cause) {
      setDeleteError(formErrors(cause, t).form ?? '');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-group seasons-panel" aria-labelledby={`${id}-title`}>
      <div className="section-heading">
        <h3 id={`${id}-title`} className="settings-heading">{a.seasons.title}</h3>
        <button
          className="button button-secondary button-with-icon"
          type="button"
          aria-haspopup="dialog"
          onClick={(event) => { opener.current = event.currentTarget; setStatus(''); setEditing('new'); }}
        >
          <PlusIcon />{a.seasons.add}
        </button>
      </div>
      <p className="field-help">{a.seasons.help}</p>
      <div role="status" aria-live="polite">
        {seasons === null && !loadError && <p>{a.seasons.loading}</p>}
        {status && <p className="success-note">{status}</p>}
      </div>
      {loadError && (
        <div role="alert">
          <p className="error-note">{loadError}</p>
          <button className="button button-secondary" type="button" onClick={() => void load()}>{t.common.retry}</button>
        </div>
      )}
      {seasons?.length === 0 && <p className="field-help">{a.seasons.empty}</p>}
      {seasons !== null && seasons.length > 0 && (
        <div className="table-scroll" tabIndex={0} role="region" aria-labelledby={`${id}-title`}>
          <table className="log-table">
            <thead>
              <tr>
                <th scope="col">{a.seasons.name}</th>
                <th scope="col">{a.seasons.startsAt}</th>
                <th scope="col">{a.seasons.endsAt}</th>
                <th scope="col">{a.seasons.status}</th>
                <th scope="col"><span className="sr-only">{a.seasons.actions}</span></th>
              </tr>
            </thead>
            <tbody>
              {seasons.map((season) => (
                <tr key={season.id}>
                  <td className="season-name">{season.name}</td>
                  <td><time dateTime={season.startsAt}>{dateTime(season.startsAt)}</time></td>
                  <td><time dateTime={season.endsAt}>{dateTime(season.endsAt)}</time></td>
                  <td className="season-status">{a.seasons.statuses[season.status]}</td>
                  <td>
                    <div className="form-actions">
                      <button
                        className="button button-icon"
                        type="button"
                        aria-label={formatTranslation(a.seasons.editTitle, { name: season.name })}
                        title={formatTranslation(a.seasons.editTitle, { name: season.name })}
                        aria-haspopup="dialog"
                        onClick={(event) => { opener.current = event.currentTarget; setStatus(''); setEditing(season); }}
                      >
                        <PencilIcon />
                      </button>
                      {season.status === 'upcoming' && (
                        <button
                          className="button button-icon"
                          type="button"
                          aria-label={formatTranslation(a.seasons.deleteTitle, { name: season.name })}
                          title={formatTranslation(a.seasons.deleteTitle, { name: season.name })}
                          aria-haspopup="dialog"
                          onClick={() => { setStatus(''); setDeleteError(''); setDeleting(season); }}
                        >
                          <TrashIcon />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <SeasonDialog
          season={editing === 'new' ? null : editing}
          returnFocusRef={opener}
          onClose={() => setEditing(null)}
          onSaved={(saved) => { setEditing(null); setStatus(formatTranslation(a.seasons.saved, { name: saved.name })); void load(); }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={formatTranslation(a.seasons.deleteTitle, { name: deleting.name })}
          description={a.seasons.deleteText}
          confirmLabel={a.seasons.deleteConfirm}
          danger
          busy={busy}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleting(null)}
        >
          {deleteError && <p className="error-note" role="alert">{deleteError}</p>}
        </ConfirmDialog>
      )}
    </section>
  );
}
