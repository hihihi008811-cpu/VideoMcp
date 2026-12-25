// Admin only. Advises whether to get a render server; it can never buy one.
import { useEffect, useState, type FormEvent } from 'react';
import type { VpsMonth, VpsReport } from '../../../shared/vps';
import { api, errorText } from '../api';
import { ErrorText, Field } from '../components';
import { when } from '../history';
import { useAction } from '../hooks';
import { count } from '../wallet';

const vnd = (amount: number) => `${count(amount)} VND`;

export function AdminVps() {
  const [report, setReport] = useState<VpsReport | null>(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    api<{ report: VpsReport }>('/admin/vps').then(
      (data) => setReport(data.report),
      (failure) => setLoadError(errorText(failure)),
    );
  }, []);

  if (!report) {
    return (
      <>
        <h1>VPS readiness</h1>
        {loadError ? <ErrorText>{loadError}</ErrorText> : <p className="muted">Loading…</p>}
      </>
    );
  }

  const approved = report.decision?.decision === 'approved';
  const months = [report.current, ...[...report.months].reverse()];
  const passed = report.checks.filter((check) => check.passed).length;

  return (
    <>
      <h1>VPS readiness</h1>
      <div className="panel">
        <p>
          <strong>
            {approved
              ? 'You approved getting a server.'
              : report.recommended
                ? 'All conditions are met. Consider getting a server.'
                : `Do not get a server yet: ${passed} of ${report.checks.length} conditions met.`}
          </strong>
        </p>
        <p className="muted">
          Video rendering is {report.renderingEnabled ? 'on' : 'off'}. Nothing here ever buys, rents
          or sets up a server.
        </p>
      </div>

      <h2>Conditions</h2>
      <ul className="rows">
        {report.checks.map((check) => (
          <li key={check.id} className="row">
            <span>
              {check.label}
              <span className="muted small block">{check.detail}</span>
            </span>
            <span className={check.passed ? 'state on' : 'state off'}>
              {check.passed ? 'Met' : 'Not met'}
            </span>
          </li>
        ))}
      </ul>

      <h2>Month by month</h2>
      <p className="muted">
        Vietnam calendar months. Admin accounts are not counted. The month in progress does not
        count towards the conditions.
      </p>
      {months.map((month) => (
        <Month key={month.month} month={month} current={month === report.current} />
      ))}

      <h2>Cash set aside</h2>
      <p>
        {report.reserve
          ? `${vnd(report.reserve.amountVnd)}, recorded ${when.format(report.reserve.recordedAt * 1000)}.`
          : 'Nothing recorded yet.'}
      </p>
      <AmountForm
        label="Reserve for the server today (VND)"
        button="Record reserve"
        path="/admin/vps/reserve"
        onSaved={setReport}
      />

      <ExpenseForm months={months.map((month) => month.month)} onSaved={setReport} />

      <h2>Server price</h2>
      <p className="muted">
        Assumed cost: {vnd(report.settings.monthlyCostVnd)} a month. Change it when you have a real
        quote.
      </p>
      <AmountForm
        label="Monthly server cost (VND)"
        button="Save price"
        path="/admin/vps/cost"
        onSaved={setReport}
      />

      <Decision report={report} onSaved={setReport} />
    </>
  );
}

function Month({ month, current }: { month: VpsMonth; current: boolean }) {
  const figures: [string, string][] = [
    ['Paying customers', `${month.payingCustomers} (${month.returningCustomers} returning)`],
    ['Revenue', vnd(month.revenueVnd)],
    ['Expenses', month.expensesVnd === null ? 'Not recorded' : vnd(month.expensesVnd)],
    [
      'Render minutes asked',
      `${count(month.renderMinutes)} (${count(month.payingRenderMinutes)} from paying)`,
    ],
    ['People who asked', count(month.renderPeople)],
  ];
  return (
    <div className="panel">
      <h3>
        {month.month}
        {current && <span className="muted"> in progress</span>}
      </h3>
      <dl className="figures">
        {figures.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function useSave(onSaved: (report: VpsReport) => void) {
  const action = useAction();
  const [notice, setNotice] = useState('');
  function save(path: string, method: 'PUT' | 'POST', body: unknown) {
    setNotice('');
    void action.run(async () => {
      onSaved((await api<{ report: VpsReport }>(path, method, body)).report);
      setNotice('Saved.');
    });
  }
  return { ...action, notice, save };
}

function AmountForm(props: {
  label: string;
  button: string;
  path: string;
  onSaved: (report: VpsReport) => void;
}) {
  const [amount, setAmount] = useState('');
  const { busy, error, notice, save } = useSave(props.onSaved);

  function submit(event: FormEvent) {
    event.preventDefault();
    save(props.path, 'PUT', { amountVnd: Number(amount) });
  }

  return (
    <form onSubmit={submit}>
      <Field label={props.label} type="number" value={amount} onChange={setAmount} />
      <ErrorText>{error}</ErrorText>
      <button type="submit" disabled={busy}>
        {props.button}
      </button>
      <span role="status" className="notice">
        {' '}
        {notice}
      </span>
    </form>
  );
}

function ExpenseForm(props: { months: string[]; onSaved: (report: VpsReport) => void }) {
  const [month, setMonth] = useState(props.months[1] ?? props.months[0]!);
  const [amount, setAmount] = useState('');
  const { busy, error, notice, save } = useSave(props.onSaved);

  function submit(event: FormEvent) {
    event.preventDefault();
    save('/admin/vps/expense', 'PUT', { month, amountVnd: Number(amount) });
  }

  return (
    <>
      <h2>Operating expenses</h2>
      <p className="muted">
        Everything the service cost in that month: domain, SePay plan, AI services and so on. Enter
        0 if it cost nothing.
      </p>
      <form onSubmit={submit}>
        <label className="field">
          <span>Month</span>
          <select value={month} onChange={(event) => setMonth(event.target.value)}>
            {props.months.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </label>
        <Field label="Total spent (VND)" type="number" value={amount} onChange={setAmount} />
        <ErrorText>{error}</ErrorText>
        <button type="submit" disabled={busy}>
          Record expenses
        </button>
        <span role="status" className="notice">
          {' '}
          {notice}
        </span>
      </form>
    </>
  );
}

function Decision(props: { report: VpsReport; onSaved: (report: VpsReport) => void }) {
  const { report } = props;
  const [confirmed, setConfirmed] = useState(false);
  const { busy, error, notice, save } = useSave(props.onSaved);
  const approved = report.decision?.decision === 'approved';

  return (
    <>
      <h2>Your decision</h2>
      {approved ? (
        <>
          <p>
            Approved {when.format(report.decision!.at * 1000)}. Rendering stays off until a render
            server has been set up and connected, which this version cannot do yet.
          </p>
          <button
            type="button"
            className="danger"
            disabled={busy}
            onClick={() => save('/admin/vps/revoke', 'POST', {})}
          >
            Withdraw approval
          </button>
        </>
      ) : (
        <>
          <p className="muted">
            Approval can be recorded only when every condition is met. It saves your decision and
            the figures. It does not spend anything.
          </p>
          <label className="check">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={!report.recommended}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            I checked these figures against my bank statements.
          </label>
          <button
            type="button"
            className="button"
            disabled={busy || !report.recommended || !confirmed}
            onClick={() => save('/admin/vps/approve', 'POST', { confirm: true })}
          >
            Record approval
          </button>
        </>
      )}
      <ErrorText>{error}</ErrorText>
      <p role="status" className="notice">
        {notice}
      </p>
    </>
  );
}
