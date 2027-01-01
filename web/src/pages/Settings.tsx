import { useEffect, useState, type FormEvent } from 'react';
import type { User } from '../../../shared/api';
import { deriveClientKey } from '../../../shared/kdf';
import { PASSWORD_MAX, PASSWORD_MIN } from '../../../shared/validation';
import { api } from '../api';
import { ErrorText, Field } from '../components';
import { useAction } from '../hooks';
import { Link, navigate } from '../router';

export function Settings(props: { user: User; onUser: (user: User | null) => void }) {
  const { user, onUser } = props;
  const [displayName, setDisplayName] = useState(user.displayName);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [notice, setNotice] = useState('');
  const profile = useAction();
  const password = useAction();
  const session = useAction();
  const removal = useAction();

  function leave() {
    onUser(null);
    navigate('/');
  }

  function saveProfile(event: FormEvent) {
    event.preventDefault();
    setNotice('');
    void profile.run(async () => {
      const data = await api<{ user: User }>('/account/profile', 'PATCH', { displayName });
      onUser(data.user);
      setNotice('Name saved.');
    });
  }

  function changePassword(event: FormEvent) {
    event.preventDefault();
    setNotice('');
    void password.run(async () => {
      await api('/account/password', 'POST', {
        currentClientKey: await deriveClientKey(user.email, current),
        newClientKey: await deriveClientKey(user.email, next),
      });
      setCurrent('');
      setNext('');
      setNotice('Password changed. Other devices were signed out.');
    });
  }

  function deleteAccount(event: FormEvent) {
    event.preventDefault();
    void removal.run(async () => {
      await api('/account', 'DELETE', {
        clientKey: await deriveClientKey(user.email, deletePassword),
        confirm,
      });
      leave();
    });
  }

  return (
    <div className="narrow">
      <h1>Settings</h1>
      <p className="muted">{user.email}</p>
      <p role="status" className="notice">
        {notice}
      </p>

      <form onSubmit={saveProfile}>
        <Field label="Name" value={displayName} onChange={setDisplayName} maxLength={80} />
        <ErrorText>{profile.error}</ErrorText>
        <button type="submit" className="button" disabled={profile.busy}>
          Save name
        </button>
      </form>

      <h2>Change password</h2>
      <form onSubmit={changePassword}>
        <Field
          label="Current password"
          type="password"
          value={current}
          onChange={setCurrent}
          autoComplete="current-password"
          maxLength={PASSWORD_MAX}
        />
        <Field
          label="New password"
          type="password"
          value={next}
          onChange={setNext}
          autoComplete="new-password"
          minLength={PASSWORD_MIN}
          maxLength={PASSWORD_MAX}
          hint={`At least ${PASSWORD_MIN} characters.`}
        />
        <ErrorText>{password.error}</ErrorText>
        <button type="submit" className="button" disabled={password.busy}>
          {password.busy ? 'Changing…' : 'Change password'}
        </button>
      </form>

      <ClaudeSpending />

      <h2>Help</h2>
      <p>
        <Link to="/docs">Documentation</Link>
      </p>

      <h2>Sign out</h2>
      <p className="muted">“Sign out everywhere” also disconnects Claude.</p>
      <ErrorText>{session.error}</ErrorText>
      <p className="actions">
        <button
          type="button"
          onClick={() => void session.run(async () => {
            await api('/auth/logout', 'POST');
            leave();
          })}
        >
          Sign out
        </button>
        <button
          type="button"
          onClick={() => void session.run(async () => {
            await api('/account/sign-out-all', 'POST');
            leave();
          })}
        >
          Sign out everywhere
        </button>
      </p>

      <h2>Delete account</h2>
      <p className="muted">
        Removes your name, email and projects. Any Credits you have left are lost. Payment and
        Credit records are kept without your personal details. This cannot be undone.
      </p>
      <form onSubmit={deleteAccount}>
        <Field
          label="Password"
          type="password"
          value={deletePassword}
          onChange={setDeletePassword}
          autoComplete="current-password"
          maxLength={PASSWORD_MAX}
        />
        <Field label="Type DELETE to confirm" value={confirm} onChange={setConfirm} />
        <ErrorText>{removal.error}</ErrorText>
        <button type="submit" className="button danger" disabled={removal.busy || confirm !== 'DELETE'}>
          Delete account
        </button>
      </form>
    </div>
  );
}

function ClaudeSpending() {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const { error, busy, run } = useAction();

  useEffect(() => {
    void run(async () => {
      setAllowed((await api<{ allowed: boolean }>('/account/claude-spending')).allowed);
    });
  }, [run]);

  function change(next: boolean) {
    void run(async () => {
      await api('/account/claude-spending', 'PATCH', { allowed: next });
      setAllowed(next);
    });
  }

  return (
    <>
      <h2>Claude</h2>
      <ErrorText>{error}</ErrorText>
      <label className="check">
        <input
          type="checkbox"
          checked={allowed === true}
          disabled={allowed === null || busy}
          onChange={(event) => change(event.target.checked)}
        />
        <span>Claude may spend Credits to make voices</span>
      </label>
      <p className="muted small">
        Off: Claude gives you a link and you press Generate yourself. On: Claude can generate after
        telling you the price. Your daily spending limit still applies.
      </p>
    </>
  );
}
