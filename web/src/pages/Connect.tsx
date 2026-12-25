import { useCallback, useEffect, useState } from 'react';
import { MCP_PATH, type Connection } from '../../../shared/oauth';
import { api, errorText } from '../api';
import { ErrorText } from '../components';
import { when } from '../history';
import { useAction } from '../hooks';

export function Connect() {
  const address = `${location.origin}${MCP_PATH}`;
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const action = useAction();

  const reload = useCallback(async () => {
    try {
      setConnections((await api<{ connections: Connection[] }>('/connections')).connections);
      setLoadError('');
    } catch (failure) {
      setLoadError(errorText(failure));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setNotice('Address copied.');
    } catch {
      setNotice('Copy did not work here. Press and hold the address to copy it.');
    }
  }

  function disconnect(connection: Connection) {
    if (!confirm(`Disconnect ${connection.clientName}?`)) return;
    setNotice('');
    void action.run(async () => {
      await api(`/connections/${encodeURIComponent(connection.id)}`, 'DELETE');
      await reload();
      setNotice('Disconnected.');
    });
  }

  return (
    <>
      <h1>Connect Claude</h1>
      <div className="panel">
        <p className="muted small">Connector address</p>
        <p className="address">{address}</p>
        <button type="button" className="button" onClick={() => void copy()}>
          Copy address
        </button>
      </div>
      <p role="status" className="notice">
        {notice}
      </p>
      <ol className="steps">
        <li>
          In a web browser, open{' '}
          <a href="https://claude.ai/customize/connectors" target="_blank" rel="noreferrer">
            claude.ai/customize/connectors
          </a>
          .
        </li>
        <li>Choose “Add”, then “Add custom connector”.</li>
        <li>Paste the address and continue. Keep OAuth as the sign-in method, then add it.</li>
        <li>Connect, sign in here if asked, and choose Allow.</li>
        <li>In a chat, ask: “What is my VideoMCP Credit balance?”</li>
      </ol>
      <p className="muted">
        Claude’s free plan allows one custom connector. Claude’s menus may change.
      </p>

      <h2>Connected now</h2>
      <ErrorText>{loadError || action.error}</ErrorText>
      {connections === null && !loadError && <p className="muted">Loading…</p>}
      {connections?.length === 0 && <p className="muted">Nothing is connected.</p>}
      <ul className="rows">
        {connections?.map((connection) => (
          <li key={connection.id} className="row">
            <span>
              {connection.clientName} ({connection.redirectHost})
              <span className="muted small block">
                Connected {when.format(connection.grantedAt * 1000)}
                {connection.lastUsedAt
                  ? `, last used ${when.format(connection.lastUsedAt * 1000)}`
                  : ', not used yet'}
              </span>
            </span>
            <button
              type="button"
              className="danger"
              disabled={action.busy}
              onClick={() => disconnect(connection)}
            >
              Disconnect
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
