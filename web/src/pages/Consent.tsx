// The screen a person sees when Claude asks to use their account.
import { useEffect, useState } from 'react';
import type { User } from '../../../shared/api';
import type { ConsentRequest } from '../../../shared/oauth';
import { api, errorText } from '../api';
import { ErrorText } from '../components';
import { useAction } from '../hooks';

type Answer = { consent: ConsentRequest; redirectTo?: undefined } | { redirectTo: string };

export function Consent({ user }: { user: User }) {
  const [request, setRequest] = useState<ConsentRequest | null>(null);
  const [loadError, setLoadError] = useState('');
  const action = useAction();

  useEffect(() => {
    api<Answer>(`/oauth/authorize${location.search}`).then(
      (data) => {
        if (data.redirectTo !== undefined) location.assign(data.redirectTo);
        else setRequest(data.consent);
      },
      (failure) => setLoadError(errorText(failure)),
    );
  }, []);

  function answer(approve: boolean) {
    void action.run(async () => {
      const { redirectTo } = await api<{ redirectTo: string }>('/oauth/authorize', 'POST', {
        query: location.search,
        approve,
      });
      location.assign(redirectTo);
    });
  }

  if (!request) {
    return loadError ? <ErrorText>{loadError}</ErrorText> : <p className="muted">Loading…</p>;
  }

  return (
    <div className="narrow">
      <h1>Let {request.clientName} use your account?</h1>
      <p>
        Signed in as <strong>{user.email}</strong>. Your answer is sent to{' '}
        <strong>{request.redirectHost}</strong>.
      </p>
      {request.loopback && (
        <p className="panel warning">
          This goes to a program on this device. Allow it only if you just started connecting
          Claude Code yourself.
        </p>
      )}
      <h2>It will be able to</h2>
      <ul>
        <li>See your Credit balance and prices</li>
        <li>See your projects and create new ones</li>
        <li>See the videos you uploaded, with their transcripts and key frames</li>
        <li>Record that you want a video rendered (free)</li>
        <li>Search the voice library and check voice prices</li>
        <li>
          Make speech with your Credits, but only if you turn on “Claude may spend Credits” in
          Settings. It is off unless you turned it on.
        </li>
      </ul>
      <p className="muted">
        It cannot buy Credits, delete anything or change your password. You can disconnect it at any
        time.
      </p>
      <ErrorText>{action.error}</ErrorText>
      <p className="actions">
        <button type="button" className="button" disabled={action.busy} onClick={() => answer(true)}>
          Allow
        </button>
        <button type="button" disabled={action.busy} onClick={() => answer(false)}>
          Cancel
        </button>
      </p>
    </div>
  );
}
