// Admin only. Accounts, Credit corrections, suspension and password reset links.
import { useEffect, useState, type FormEvent } from 'react';
import {
  REASON_MAX,
  REASON_MIN,
  RESET_MINUTES,
  type AdminAction,
  type AdminPeople,
  type AdminUser,
} from '../../../shared/admin';
import { api, errorText } from '../api';
import { ErrorText } from '../components';
import { when } from '../history';
import { useAction } from '../hooks';
import { Link } from '../router';
import { count } from '../wallet';

const DONE: Record<AdminAction['action'], string> = {
  suspend: 'Suspended',
  restore: 'Restored',
  reset_link: 'Made a reset link for',
  reset_used: 'Reset link used by',
  credits: 'Changed Credits of',
};

const date = (seconds: number) => when.format(new Date(seconds * 1000));

function Account({ user, reload }: { user: AdminUser; reload: () => Promise<void> }) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [link, setLink] = useState('');
  const [message, setMessage] = useState('');
  // Kept until the change succeeds, so that a retry cannot apply it twice.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const { busy, error, run } = useAction();
  const base = `/admin/users/${user.id}`;
  const value = Number(amount);
  const reasonReady = reason.trim().length >= REASON_MIN;

  const act = (action: () => Promise<string>) =>
    void run(async () => {
      setMessage('');
      setMessage(await action());
    });

  function credits(event: FormEvent) {
    event.preventDefault();
    const words = value > 0 ? `Add ${value} Credits to` : `Remove ${-value} Credits from`;
    if (!confirm(`${words} ${user.email}?`)) return;
    act(async () => {
      await api(`${base}/credits`, 'POST', { amount: value, reason, requestId });
      setAmount('');
      setRequestId(crypto.randomUUID());
      await reload();
      return 'Credits changed.';
    });
  }

  function status() {
    const next = user.status === 'active' ? 'suspended' : 'active';
    if (!confirm(`${next === 'active' ? 'Restore' : 'Suspend'} ${user.email}?`)) return;
    act(async () => {
      await api(`${base}/status`, 'POST', { status: next, reason });
      setLink('');
      await reload();
      return next === 'active' ? 'Account restored.' : 'Account suspended.';
    });
  }

  function reset() {
    if (!confirm(`Make a password reset link for ${user.email}? Anyone with it can set the password.`)) return;
    act(async () => {
      const made = await api<{ url: string }>(`${base}/reset-link`, 'POST', {});
      setLink(made.url);
      await reload();
      return `Send this link to the person only. It works once, for ${RESET_MINUTES} minutes.`;
    });
  }

  return (
    <details className="panel">
      <summary>
        <strong>{user.displayName}</strong> {user.email}
        {user.status === 'suspended' && <span className="state"> Suspended</span>}
        {user.role === 'admin' && <span className="state on"> Admin</span>}
      </summary>
      <p className="muted small">
        {`Joined ${date(user.createdAt)}. Bought Credits: ${count(user.purchased)}. Videos: ${user.videos}.`}
      </p>
      <form onSubmit={credits}>
        <label className="field">
          <span>Credits to add (minus to remove)</span>
          <input
            type="number"
            step="1"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Reason (kept in the record)</span>
          <input value={reason} maxLength={REASON_MAX} onChange={(event) => setReason(event.target.value)} />
        </label>
        <p className="actions">
          <button type="submit" className="button" disabled={busy || !Number.isInteger(value) || value === 0 || !reasonReady}>
            Change Credits
          </button>
          {user.role === 'user' && (
            <button type="button" disabled={busy || !reasonReady} onClick={status}>
              {user.status === 'active' ? 'Suspend' : 'Restore'}
            </button>
          )}
          {user.role === 'user' && user.status === 'active' && (
            <button type="button" disabled={busy} onClick={reset}>
              Password reset link
            </button>
          )}
        </p>
      </form>
      <ErrorText>{error}</ErrorText>
      {message && <p role="status">{message}</p>}
      {link && (
        <>
          <input readOnly value={link} aria-label="Reset link" onFocus={(event) => event.target.select()} />
          <p className="actions">
            <button type="button" onClick={() => act(async () => {
              await navigator.clipboard.writeText(link);
              return 'Link copied.';
            })}>
              Copy link
            </button>
          </p>
        </>
      )}
    </details>
  );
}

export function AdminUsers() {
  const [people, setPeople] = useState<AdminPeople | null>(null);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState('');

  const load = (query: string) =>
    api<AdminPeople>(`/admin/users?q=${encodeURIComponent(query)}`).then(
      (data) => {
        setPeople(data);
        setShown(query);
        setLoadError('');
      },
      (failure) => setLoadError(errorText(failure)),
    );

  useEffect(() => {
    void load('');
  }, []);

  if (!people) {
    return (
      <>
        <h1>Users</h1>
        {loadError ? <ErrorText>{loadError}</ErrorText> : <p className="muted">Loading…</p>}
      </>
    );
  }

  const { overview } = people;
  return (
    <>
      <h1>Users</h1>
      <div className="panel">
        <p>{`Active: ${overview.active}. Suspended: ${overview.suspended}. New in 7 days: ${overview.newThisWeek}.`}</p>
        <p>{`Bought Credits not yet spent: ${count(overview.purchasedHeld)}.`}</p>
        <p>{`Paid this month: ${count(overview.vndThisMonth)} VND.`}</p>
        {overview.paymentsWaiting > 0 && (
          <p>
            <Link to="/admin/payments">{`Payments waiting for you: ${overview.paymentsWaiting}`}</Link>
          </p>
        )}
      </div>

      <form
        className="search"
        onSubmit={(event) => {
          event.preventDefault();
          void load(search);
        }}
      >
        <label className="field">
          <span>Search by email or name</span>
          <input type="search" value={search} maxLength={100} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <button type="submit">Search</button>
      </form>
      <ErrorText>{loadError}</ErrorText>
      {people.users.length === 0 && <p className="muted">No accounts found.</p>}
      {people.users.map((user) => (
        <Account key={user.id} user={user} reload={() => load(shown)} />
      ))}
      {people.users.length === 50 && <p className="muted small">Showing the newest 50. Search to find others.</p>}

      <h2>Recent admin actions</h2>
      {people.actions.length === 0 ? (
        <p className="muted">None yet.</p>
      ) : (
        <ul className="rows">
          {people.actions.map((action) => (
            <li key={action.id}>
              <p>{`${DONE[action.action]} ${action.userEmail}`}</p>
              <p className="muted small">
                {`${date(action.createdAt)} by ${action.adminEmail}${action.detail ? `. ${action.detail}` : ''}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
