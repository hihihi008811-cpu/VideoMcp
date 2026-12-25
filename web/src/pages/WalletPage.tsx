import { useEffect, useState, type FormEvent } from 'react';
import {
  maxQuantity,
  MAX_SPENDING_LIMIT,
  type Estimate,
  type Rate,
  type RateUnit,
  type Wallet,
} from '../../../shared/credits';
import { DEMAND_MAX_MINUTES } from '../../../shared/vps';
import { api, errorText } from '../api';
import { ErrorText, Field } from '../components';
import { History } from '../history';
import { useAction, useStatus } from '../hooks';
import { Link } from '../router';
import { Balances, count, useWallet } from '../wallet';

const PER: Record<RateUnit, string> = {
  job: 'per job',
  minute: 'per minute',
  '1000_chars': 'per 1,000 characters',
};

const QUANTITY: Record<RateUnit, string> = {
  job: '',
  minute: 'Length in seconds',
  '1000_chars': 'Number of characters',
};

const ENTRY = {
  daily_reset: 'Daily reset',
  purchase: 'Top-up',
  reserve: 'Held for a job',
  release: 'Refund',
  adjustment: 'Adjustment',
};

export function WalletPage() {
  const { wallet, error, reload, setWallet } = useWallet();
  return (
    <>
      <h1>Credits</h1>
      <ErrorText>{error}</ErrorText>
      {!wallet && !error && <p className="muted">Loading…</p>}
      {wallet && (
        <>
          <Balances wallet={wallet} onReset={reload} />
          <p className="actions">
            <Link to="/topup" className="button">
              Top up
            </Link>
            <Link to="/payments" className="secondary">
              Payment history
            </Link>
          </p>
          <Estimator wallet={wallet} />
          <SpendingLimit wallet={wallet} onSaved={setWallet} />
          <h2>Balance history</h2>
          <History
            path="/credits/history"
            empty="Nothing yet."
            row={(entry) => ({
              title: ENTRY[entry.type],
              detail: entry.bucket === 'daily' ? 'Daily' : 'Purchased',
              amount: `${entry.amount > 0 ? '+' : ''}${count(entry.amount)}`,
              at: entry.createdAt,
            })}
          />
          <p>
            <Link to="/usage">See what your Credits were used for</Link>
          </p>
        </>
      )}
    </>
  );
}

function Estimator({ wallet }: { wallet: Wallet }) {
  const [rates, setRates] = useState<Rate[]>([]);
  const [loadError, setLoadError] = useState('');
  const [operation, setOperation] = useState('render_720p');
  const [quantity, setQuantity] = useState('60');
  const [result, setResult] = useState<Estimate | null>(null);
  const action = useAction();
  const rate = rates.find((item) => item.operation === operation);
  const rendering = useStatus()?.renderingEnabled ?? false;

  // An estimate is out of date once the balance or the limit changes.
  useEffect(() => setResult(null), [wallet]);

  useEffect(() => {
    api<{ rates: Rate[] }>('/credits/rates').then(
      (data) => setRates(data.rates),
      (failure) => setLoadError(errorText(failure)),
    );
  }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!rate) return;
    setResult(null);
    void action.run(async () => {
      const item =
        rate.unit === 'job' ? { operation } : { operation, quantity: Number(quantity) };
      const data = await api<{ estimate: Estimate }>('/credits/estimate', 'POST', {
        items: [item],
      });
      setResult(data.estimate);
    });
  }

  return (
    <>
      <h2>Prices</h2>
      <p className="muted">
        At these prices, 100 Daily Credits cover about one 60-second 720p video once the video
        tools arrive. Each job rounds up, and prices may change.
      </p>
      <ErrorText>{loadError}</ErrorText>
      <ul className="rows">
        {rates.map((item) => (
          <li key={item.operation} className="row">
            <span>
              {item.label}
              {!item.dailyAllowed && (
                <span className="muted small block">Purchased Credits only</span>
              )}
              {Boolean(item.needsServer) && !rendering && (
                <span className="muted small block">Not available yet</span>
              )}
            </span>
            <span className="muted">
              {item.credits === 0 ? 'Free' : `${item.credits} ${PER[item.unit]}`}
            </span>
          </li>
        ))}
      </ul>

      <h2>Estimate a job</h2>
      <form onSubmit={submit} className="panel">
        <label className="field">
          <span>Operation</span>
          <select
            value={operation}
            onChange={(event) => {
              setOperation(event.target.value);
              setResult(null);
            }}
          >
            {rates.map((item) => (
              <option key={item.operation} value={item.operation}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        {rate && rate.unit !== 'job' && (
          <label className="field">
            <span>{QUANTITY[rate.unit]}</span>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={maxQuantity(rate.unit)}
              step={1}
              required
              value={quantity}
              onChange={(event) => {
                setQuantity(event.target.value);
                setResult(null);
              }}
            />
          </label>
        )}
        <ErrorText>{action.error}</ErrorText>
        <button type="submit" className="button" disabled={action.busy || !rate}>
          {action.busy ? 'Estimating…' : 'Estimate cost'}
        </button>
        {result && (
          <p role="status">
            <strong>{count(result.total)} Credits</strong>: {count(result.fromDaily)} Daily and{' '}
            {count(result.fromPurchased)} Purchased.
            {result.blockedBy === 'rendering_disabled' &&
              ' This cannot run yet: the studio has no render server.'}
            {result.blockedBy === 'insufficient_credits' && ' You do not have enough Credits.'}
            {result.blockedBy === 'spending_limit' && ' This would pass your daily limit.'}
            {result.blockedBy === 'needs_purchased' &&
              ' Daily Credits cannot cover this, and you need more Purchased Credits.'}
          </p>
        )}
        {result?.blockedBy === 'rendering_disabled' && operation.startsWith('render_') && (
          <RenderRequest
            key={`${operation}:${quantity}`}
            resolution={operation === 'render_1080p' ? '1080p' : '720p'}
            minutes={Math.min(DEMAND_MAX_MINUTES, Math.ceil(Number(quantity) / 60))}
          />
        )}
      </form>
    </>
  );
}

/** Tells the owner this is wanted. It is free and holds nothing. */
function RenderRequest(props: { resolution: string; minutes: number }) {
  const [sent, setSent] = useState(false);
  const action = useAction();

  function send() {
    void action.run(async () => {
      await api('/render-requests', 'POST', props);
      setSent(true);
    });
  }

  return (
    <>
      <ErrorText>{action.error}</ErrorText>
      {sent ? (
        <p role="status" className="notice">
          Request recorded. Nothing was charged.
        </p>
      ) : (
        <button type="button" disabled={action.busy} onClick={send}>
          I need this render
        </button>
      )}
    </>
  );
}

function SpendingLimit(props: { wallet: Wallet; onSaved: (wallet: Wallet) => void }) {
  const { wallet, onSaved } = props;
  const [value, setValue] = useState(wallet.spendingLimit?.toString() ?? '');
  const [notice, setNotice] = useState('');
  const action = useAction();

  function save(limit: number | null) {
    setNotice('');
    void action.run(async () => {
      const data = await api<{ wallet: Wallet }>('/credits/limit', 'PATCH', { limit });
      onSaved(data.wallet);
      setValue(data.wallet.spendingLimit?.toString() ?? '');
      setNotice(limit === null ? 'Limit removed.' : 'Limit saved.');
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    save(Number(value));
  }

  return (
    <>
      <h2>Daily spending limit</h2>
      <p className="muted">
        {wallet.spendingLimit === null
          ? 'No limit set.'
          : `Jobs stop once a day’s total would pass ${count(wallet.spendingLimit)} Credits.`}{' '}
        Used today: {count(wallet.spentToday)}.
      </p>
      <form onSubmit={submit}>
        <Field
          label="Most Credits to spend per day"
          type="number"
          value={value}
          onChange={setValue}
          maxLength={String(MAX_SPENDING_LIMIT).length}
        />
        <ErrorText>{action.error}</ErrorText>
        <span className="actions">
          <button type="submit" disabled={action.busy}>
            Save limit
          </button>
          {wallet.spendingLimit !== null && (
            <button type="button" disabled={action.busy} onClick={() => save(null)}>
              Remove limit
            </button>
          )}
        </span>
        <p role="status" className="notice">
          {notice}
        </p>
      </form>
    </>
  );
}
