import { useState, type FormEvent } from 'react';
import type { User } from '../../../shared/api';
import { deriveClientKey } from '../../../shared/kdf';
import { PASSWORD_MAX, PASSWORD_MIN } from '../../../shared/validation';
import { api } from '../api';
import { ErrorText, Field } from '../components';
import { useAction, useStatus } from '../hooks';
import { Link, navigate, takeRememberedPage } from '../router';

export function AuthPage(props: {
  mode: 'login' | 'register';
  onUser: (user: User) => void;
  /** Set when signing in on the way to something else: the address must not change. */
  stay?: { note: string; onSwitch: () => void };
}) {
  const register = props.mode === 'register';
  const status = useStatus();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const { busy, error, run } = useAction();

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const clientKey = await deriveClientKey(email, password);
      const body = register
        ? { email, clientKey, displayName, inviteCode }
        : { email, clientKey };
      const { user } = await api<{ user: User }>(`/auth/${props.mode}`, 'POST', body);
      props.onUser(user);
      if (!props.stay) navigate(takeRememberedPage());
    });
  }

  return (
    <div className="narrow">
      <h1>{register ? 'Create your account' : 'Sign in'}</h1>
      {props.stay && <p>{props.stay.note}</p>}
      {status && !status.configured && (
        <ErrorText>The site owner has not finished setting up sign-in (AUTH_PEPPER).</ErrorText>
      )}
      <form onSubmit={submit}>
        {register && (
          <Field
            label="Name"
            value={displayName}
            onChange={setDisplayName}
            autoComplete="name"
            maxLength={80}
          />
        )}
        <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" />
        <Field
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete={register ? 'new-password' : 'current-password'}
          minLength={register ? PASSWORD_MIN : undefined}
          maxLength={PASSWORD_MAX}
          hint={register ? `At least ${PASSWORD_MIN} characters.` : undefined}
        />
        {register && status?.inviteRequired && (
          <Field label="Invite code" value={inviteCode} onChange={setInviteCode} />
        )}
        <ErrorText>{error}</ErrorText>
        <button type="submit" className="button" disabled={busy}>
          {busy ? 'Checking password…' : register ? 'Create account' : 'Sign in'}
        </button>
      </form>
      {!register && <p className="muted small">Forgot your password? Ask the site owner for a reset link.</p>}
      <p className="muted">
        {register ? 'Already have an account? ' : 'New here? '}
        {props.stay ? (
          <button type="button" onClick={props.stay.onSwitch}>
            {register ? 'Sign in' : 'Create account'}
          </button>
        ) : (
          <Link to={register ? '/login' : '/register'}>
            {register ? 'Sign in' : 'Create account'}
          </Link>
        )}
      </p>
    </div>
  );
}
