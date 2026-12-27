import { useEffect, useState } from 'react';
import type { AdminVoiceModel, AdminVoices as View } from '../../../shared/voices';
import { api } from '../api';
import { ErrorText } from '../components';
import { when } from '../history';
import { useAction } from '../hooks';
import { count } from '../wallet';

const SECRETS: Record<string, string> = {
  google: 'GOOGLE_TTS_API_KEY',
  fpt: 'FPT_TTS_API_KEY',
  gemini: 'GEMINI_API_KEY',
};
const USE = {
  allowed: 'Commercial use allowed',
  restricted: 'Commercial use has a condition',
  unreviewed: 'Licence not checked',
  forbidden: 'Commercial use forbidden',
};

export function AdminVoices() {
  const [view, setView] = useState<View | null>(null);
  const [notice, setNotice] = useState('');
  const action = useAction();
  const { run } = action;

  useEffect(() => {
    void run(async () => setView(await api<View>('/admin/voices')));
  }, [run]);

  function sync(provider: string) {
    setNotice('');
    void run(async () => {
      const next = await api<View & { found: number }>('/admin/voices/sync', 'POST', { provider });
      setView(next);
      setNotice(`The provider listed ${count(next.found)} voices.`);
    });
  }

  function change(models: AdminVoiceModel[], enabled: boolean) {
    const what = models.length === 1 ? models[0]!.name : `${models.length} models`;
    const question = enabled
      ? `Switch on ${what}? This means you have read the licence notes and accept them.`
      : `Switch off ${what}?`;
    if (!confirm(question)) return;
    setNotice('');
    void run(async () => {
      setView(
        await api<View>('/admin/voices/enable', 'POST', {
          ids: models.map((model) => model.id),
          enabled,
          accepted: enabled,
        }),
      );
      setNotice(enabled ? 'Switched on.' : 'Switched off.');
    });
  }

  const checked =
    view?.models.filter((model) => model.commercialUse === 'restricted' && !model.enabled) ?? [];

  return (
    <>
      <h1>Voice setup</h1>
      <ErrorText>{action.error}</ErrorText>
      <p role="status" className="notice">
        {notice}
      </p>
      {view === null && !action.error && <p className="muted">Loading…</p>}
      <ul className="rows">
        {view?.providers.map((provider) => (
          <li key={provider.id} className="row">
            <span>
              {provider.name}
              <span className="muted small block">
                {!provider.configured
                  ? `Needs configuration: add the secret ${SECRETS[provider.id]}`
                  : `${count(provider.voices)} voices in the library. ${
                      provider.syncedAt
                        ? `Synced ${when.format(provider.syncedAt * 1000)}`
                        : 'Not synced yet'
                    }`}
              </span>
            </span>
            <button
              type="button"
              aria-label={`Sync ${provider.name}`}
              disabled={!provider.configured || action.busy}
              onClick={() => sync(provider.id)}
            >
              Sync
            </button>
          </li>
        ))}
      </ul>

      <h2>Models</h2>
      {view?.models.length === 0 && <p className="muted">Sync a provider to see its models.</p>}
      {checked.length > 0 && (
        <div className="panel warning">
          <p>
            {checked.length} models have a checked dataset licence with one condition. Read it below
            before switching them on.
          </p>
          <p className="small">{checked[0]!.licenseNote}</p>
          <button type="button" disabled={action.busy} onClick={() => change(checked, true)}>
            Switch on these {checked.length}
          </button>
        </div>
      )}
      <ul className="rows">
        {view?.models.map((model) => (
          <li key={model.id} className="row">
            <span>
              {model.name}
              <span className="muted small block">
                {model.provider}, {count(model.voices)} {model.voices === 1 ? 'voice' : 'voices'}.{' '}
                {USE[model.commercialUse]}.{' '}
                {model.licenseNote}{' '}
                <a href={model.licenseUrl} target="_blank" rel="noreferrer">
                  {model.licenseName}
                </a>
              </span>
            </span>
            <button
              type="button"
              aria-label={`${model.enabled ? 'Switch off' : 'Switch on'} ${model.name}`}
              disabled={action.busy || model.commercialUse === 'forbidden'}
              onClick={() => change([model], !model.enabled)}
            >
              {model.enabled ? 'On' : 'Off'}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
