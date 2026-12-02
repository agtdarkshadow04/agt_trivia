import { type FormEvent, type RefObject, useEffect, useId, useState } from 'react';
import type { MemberSession } from '../lib/api';
import { changeMemberPassword, getMemberPreferences, memberIamSignIn, memberSignIn, memberSignOut, setMemberPreferences } from '../lib/playerApi';
import { confirmationError, errorsOf, newPasswordError, requiredError } from '../lib/validation';
import { Dialog } from './Dialog';
import { formErrors, noFormErrors, TextField } from './Field';
import { useI18n } from './I18n';
import { LogInIcon, LogOutIcon } from './Icons';
import { useViewHeading } from './useViewHeading';

/**
 * `?page=login` (#17): the member sign-in, with a local account or, while AGT
 * sign-in is available, an AGT account (#18). Local accounts are created by
 * the Admin, AGT members at their first sign-in; there is no other
 * registration. Anonymous visitors can play without an account.
 */
export function SignIn({ agtSignIn, onSignedIn }: { agtSignIn: boolean; onSignedIn(member: MemberSession): void }) {
  const { t } = useI18n();
  const heading = useViewHeading('login');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState(noFormErrors);
  const [method, setMethod] = useState<'local' | 'agt'>('local');
  const agt = agtSignIn && method === 'agt';
  const labels = { travellerName: t.login.travellerName };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get(agt ? 'travellerName' : 'username'));
    const password = String(data.get('password'));
    const problems = errorsOf(requiredError(agt ? 'travellerName' : 'username', name.trim()), requiredError('password', password));
    setErrors(formErrors(problems, t, labels));
    if (problems.length) return;
    setBusy(true);
    try {
      onSignedIn(await (agt ? memberIamSignIn(name.trim(), password) : memberSignIn(name, password)));
    } catch (cause) {
      setErrors(formErrors(cause, t, labels));
      setBusy(false);
    }
  }

  return (
    <section className="auth-card" aria-labelledby="member-login-title">
      <p className="eyebrow">{t.login.eyebrow}</p>
      <h1 id="member-login-title" ref={heading} tabIndex={-1}>{t.login.title}</h1>
      <p>{agt ? t.login.agtText : t.login.text}</p>
      {agtSignIn && (
        <fieldset className="sign-in-methods">
          <legend>{t.login.methods}</legend>
          {(['local', 'agt'] as const).map((value) => (
            <label key={value} className="check-field">
              <input type="radio" name="method" value={value} checked={method === value} onChange={() => { setMethod(value); setErrors(noFormErrors); }} />
              {value === 'local' ? t.login.localTab : t.login.agtTab}
            </label>
          ))}
        </fieldset>
      )}
      {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
      <form key={method} className="stack-form" noValidate onSubmit={(event) => void submit(event)}>
        {agt
          ? <TextField label={t.login.travellerName} name="travellerName" autoComplete="username" autoCapitalize="none" required error={errors.fields.travellerName} />
          : <TextField label={t.fields.username} name="username" autoComplete="username" autoCapitalize="none" required error={errors.fields.username} />}
        <TextField label={t.fields.password} name="password" type="password" autoComplete="current-password" required error={errors.fields.password} />
        <div className="form-actions">
          <button className="button button-primary button-with-icon" disabled={busy} type="submit"><LogInIcon />{busy ? t.login.submitting : t.login.submit}</button>
        </div>
      </form>
    </section>
  );
}

/** A local member changes their password (AUTH-4): their other sessions end. */
function ChangePassword({ onChanged }: { onChanged(member: MemberSession): void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [errors, setErrors] = useState(noFormErrors);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const currentPassword = String(data.get('currentPassword'));
    const password = String(data.get('password'));
    setDone(false);
    // FE-6: the server's own rules first; it stays the authority.
    const problems = errorsOf(requiredError('currentPassword', currentPassword), newPasswordError(password), confirmationError(password, String(data.get('passwordConfirmation'))));
    setErrors(formErrors(problems, t));
    if (problems.length) return;
    setBusy(true);
    try {
      const member = await changeMemberPassword(currentPassword, password);
      form.reset();
      setDone(true);
      onChanged(member);
    } catch (cause) {
      setErrors(formErrors(cause, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h3 className="settings-heading">{t.account.passwordTitle}</h3>
      <div role="status">{done && <p className="success-note">{t.account.done}</p>}</div>
      {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
      <form className="stack-form" noValidate onSubmit={(event) => void submit(event)}>
        <TextField label={t.account.currentPassword} name="currentPassword" type="password" autoComplete="current-password" required error={errors.fields.currentPassword} />
        <TextField label={t.account.newPassword} name="password" type="password" autoComplete="new-password" required error={errors.fields.password} help={t.account.passwordHelp} />
        <TextField label={t.account.confirm} name="passwordConfirmation" type="password" autoComplete="new-password" required error={errors.fields.passwordConfirmation} />
        <div className="form-actions">
          <button className="button button-secondary" disabled={busy} type="submit">{busy ? t.account.submitting : t.account.submit}</button>
        </div>
      </form>
    </>
  );
}

/**
 * "Show me on leaderboards" (#49): the member's own choice, off until they
 * turn it on, for every public board, the ranked board included (#92);
 * saved at once, with the outcome in a live region.
 */
function LeaderboardOptIn() {
  const { t, error } = useI18n();
  const helpId = useId();
  const [optIn, setOptIn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');

  useEffect(() => {
    getMemberPreferences().then((preferences) => setOptIn(preferences.leaderboardOptIn), (cause) => setProblem(error(cause)));
  }, [error]);

  async function change(next: boolean) {
    const previous = optIn;
    // The box follows the click at once, and goes back if saving fails.
    setOptIn(next);
    setBusy(true);
    setMessage('');
    setProblem('');
    try {
      const { preferences: saved } = await setMemberPreferences(next);
      setOptIn(saved.leaderboardOptIn);
      setMessage(saved.leaderboardOptIn ? t.account.optInOn : t.account.optInOff);
    } catch (cause) {
      setOptIn(previous);
      setProblem(error(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="account-opt-in">
      <label className="check-field">
        <input
          type="checkbox"
          checked={optIn ?? false}
          disabled={optIn === null || busy}
          aria-describedby={helpId}
          onChange={(event) => void change(event.target.checked)}
        />
        {t.account.optIn}
      </label>
      <p id={helpId} className="field-help">{t.account.optInHelp}</p>
      <div role="status">{message && <p className="success-note">{message}</p>}</div>
      {problem && <p className="error-note" role="alert">{problem}</p>}
    </div>
  );
}

/** The member menu (#17): who is signed in, leaderboards (#49), the password change and Sign out. */
export function AccountDialog({ member, leaderboards = false, onClose, onChanged, onSignedOut, returnFocusRef }: {
  member: MemberSession;
  /** Any public board, `leaderboards.enabled` (#49) or `ranked.enabled` (#66): offer the opt-in (#92). */
  leaderboards?: boolean;
  onClose(): void;
  onChanged(member: MemberSession): void;
  onSignedOut(): void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const { t, error } = useI18n();
  const [signOutError, setSignOutError] = useState('');

  async function signOut() {
    try {
      await memberSignOut();
      onSignedOut();
    } catch (cause) {
      setSignOutError(error(cause));
    }
  }

  return (
    <Dialog title={t.account.title} eyebrow={t.login.eyebrow} onClose={onClose} returnFocusRef={returnFocusRef}>
      <dl className="account-details">
        <div><dt>{t.fields.displayName}</dt><dd>{member.displayName}</dd></div>
        {member.username && <div><dt>{t.fields.username}</dt><dd>{member.username}</dd></div>}
        <div><dt>{t.fields.role}</dt><dd>{t.roles[member.role]}</dd></div>
      </dl>
      {leaderboards && <LeaderboardOptIn />}
      {member.authSource === 'local' ? <ChangePassword onChanged={onChanged} /> : <p className="field-help">{t.account.agtPassword}</p>}
      {signOutError && <p className="error-note" role="alert">{signOutError}</p>}
      <div className="form-actions account-sign-out">
        <button className="button button-secondary button-with-icon" type="button" onClick={() => void signOut()}><LogOutIcon />{t.layout.signOut}</button>
      </div>
    </Dialog>
  );
}
