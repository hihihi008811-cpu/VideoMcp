// Admin only. How full video storage is, and whether extra storage is on sale.
import { useEffect, useState } from 'react';
import { sizeText, type StorageReport } from '../../../shared/media';
import { api, errorText } from '../api';
import { ErrorText } from '../components';
import { useAction } from '../hooks';
import { count } from '../wallet';

export function AdminStorage() {
  const [report, setReport] = useState<StorageReport | null>(null);
  const [loadError, setLoadError] = useState('');
  const action = useAction();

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

  return (
    <>
      <h1>Video storage</h1>
      <div className="panel">
        <p>
          <strong>{report.storageReady ? 'R2 is connected.' : 'R2 is not connected yet.'}</strong>
        </p>
        <meter min={0} max={report.totalBytes} value={report.usedBytes} aria-label="Storage used" />
        <p>{`${sizeText(report.usedBytes)} of ${sizeText(report.totalBytes)} used. Videos stored: ${report.videos}.`}</p>
        <p className="muted small">
          R2 is free up to 10 GB. Above that Cloudflare charges your card, so keep this limit under
          it unless you decide to pay.
        </p>
      </div>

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
