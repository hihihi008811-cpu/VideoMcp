// Admin only. How full video storage is, whether it works, and whether extra storage is on sale.
import { useEffect, useState } from 'react';
import { sizeText, type StorageCheck, type StorageReport } from '../../../shared/media';
import { api, errorText } from '../api';
import { ErrorText } from '../components';
import { useAction } from '../hooks';
import { count } from '../wallet';

const NAMES = { r2: 'Cloudflare R2', b2: 'Backblaze B2' };

export function AdminStorage() {
  const [report, setReport] = useState<StorageReport | null>(null);
  const [loadError, setLoadError] = useState('');
  const [checks, setChecks] = useState<StorageCheck[] | null>(null);
  const action = useAction();
  const testing = useAction();

  useEffect(() => {
    api<{ report: StorageReport }>('/admin/storage').then(
      (data) => setReport(data.report),
      (failure) => setLoadError(errorText(failure)),
    );
  }, []);

  if (!report) {
    return (
      <>
        <h1>Video storage</h1>
        {loadError ? <ErrorText>{loadError}</ErrorText> : <p className="muted">Loading…</p>}
      </>
    );
  }

  const toggle = () =>
    void action.run(async () => {
      const data = await api<{ report: StorageReport }>('/admin/storage', 'PATCH', {
        addonsEnabled: !report.addonsEnabled,
      });
      setReport(data.report);
    });

  const test = () =>
    void testing.run(async () => {
      setChecks(null);
      const data = await api<{ checks: StorageCheck[] }>('/admin/storage/test', 'POST', {});
      setChecks(data.checks);
    });

  const name = report.provider ? NAMES[report.provider] : 'Storage';
  const failed = checks?.filter((check) => !check.ok).length;

  return (
    <>
      <h1>Video storage</h1>
      <div className="panel">
        <p>
          <strong>
            {report.storageReady ? `New videos go to ${name}.` : `${name} is not set up yet.`}
          </strong>
        </p>
        {report.problems.map((problem) => (
          <p key={problem} className="error">
            {problem}
          </p>
        ))}
        <meter min={0} max={report.totalBytes} value={report.usedBytes} aria-label="Storage used" />
        <p>{`${sizeText(report.usedBytes)} of ${sizeText(report.totalBytes)} used. Videos stored: ${report.videos}.`}</p>
        <p className="muted small">
          {report.provider === 'b2'
            ? 'Backblaze stores the first 10 GB free. Keep this limit under it unless you decide to pay.'
            : 'R2 is free up to 10 GB. Above that Cloudflare charges your card, so keep this limit under it unless you decide to pay.'}
        </p>
      </div>

      <h2>Test storage</h2>
      <p className="muted small">
        Writes a few small files to {name}, reads them back and deletes them. Videos are not
        touched.
      </p>
      <p>
        <button type="button" onClick={test} disabled={testing.busy || !report.storageReady}>
          {testing.busy ? 'Testing…' : 'Test storage'}
        </button>
      </p>
      <ErrorText>{testing.error}</ErrorText>
      {checks && (
        <>
          <p role="status">
            <strong>{failed ? `${failed} of ${checks.length} checks failed.` : `All ${checks.length} checks passed.`}</strong>
          </p>
          <ul className="rows">
            {checks.map((check) => (
              <li key={check.name}>
                <span>{`${check.ok ? '✓' : '✗'} ${check.name}`}</span>
                {!check.ok && <p className="error">{check.detail}</p>}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>Extra storage for sale</h2>
      <p>
        {report.addonsEnabled
          ? `On. ${sizeText(report.soldBytes)} sold and still running.`
          : 'Off. Nobody can buy it.'}
      </p>
      <p className="muted small">
        At most half of the total can be sold. Prices are rows in the storage_plans table.
      </p>
      <ul className="rows">
        {report.plans.map((plan) => (
          <li key={plan.id} className="row">
            <span>{plan.label}</span>
            <span className="muted">{`${count(plan.credits)} Credits`}</span>
          </li>
        ))}
      </ul>
      <p>
        <button type="button" onClick={toggle} disabled={action.busy}>
          {report.addonsEnabled ? 'Stop selling' : 'Start selling at these prices'}
        </button>
      </p>
      <ErrorText>{action.error}</ErrorText>
    </>
  );
}
