// Opened from a link an admin sends to someone who forgot their password.
import { useEffect, useState, type FormEvent } from 'react';
import { deriveClientKey } from '../../../shared/kdf';
import { PASSWORD_MAX, PASSWORD_MIN } from '../../../shared/validation';
import { api, errorText } from '../api';
import { ErrorText, Field } from '../components';
import { useAction } from '../hooks';
import { Link } from '../router';

export function ResetPassword() {
  const [token] = useState(() => location.hash.slice(1));
  const [email, setEmail] = useState('');
  const [loadError, setLoadError] = useState('');
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();

  useEffect(() => {
    api<{ email: string }>('/auth/reset/check', 'POST', { token }).then(
      (data) => setEmail(data.email),
      (failure) => setLoadError(errorText(failure)),
    );
  }, [token]);

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const clientKey = await deriveClientKey(email, password);
      await api('/auth/reset', 'POST', { token, clientKey });
      setDone(true);
    });
  }

  return (
    <div className="narrow">
      <h1>Set a new password</h1>
      {done ? (
        <p>
          Password changed. <Link to="/login">Sign in</Link> with the new one.
        </p>
      ) : !email ? (
        loadError ? <ErrorText>{loadError}</ErrorText> : <p className="muted">Loading…</p>
      ) : (
        <form onSubmit={submit}>
          <p>
            For <strong>{email}</strong>.
          </p>
          <Field
            label="New password"
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            minLength={PASSWORD_MIN}
            maxLength={PASSWORD_MAX}
            hint={`At least ${PASSWORD_MIN} characters.`}
          />
          <ErrorText>{error}</ErrorText>
          <button type="submit" className="button" disabled={busy}>
            {busy ? 'Saving…' : 'Save password'}
          </button>
        </form>
      )}
    </div>
  );
}
