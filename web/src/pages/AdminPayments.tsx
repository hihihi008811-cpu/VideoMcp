import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AdminOrder, Review } from '../../../shared/payments';
import { api } from '../api';
import { ErrorText } from '../components';
import { when } from '../history';
import { useAction } from '../hooks';
import { count } from '../wallet';

interface View {
  orders: AdminOrder[];
  reviews: Review[];
}

export function AdminPayments() {
  const [view, setView] = useState<View | null>(null);
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState('');
  const loading = useAction();
  const { run } = loading;

  const load = useCallback(
    async (wanted: string) => {
      setView(await api<View>(`/admin/payments?code=${encodeURIComponent(wanted)}`));
    },
    [],
  );
  useEffect(() => {
    void run(() => load(''));
  }, [run, load]);

  function search(event: FormEvent) {
    event.preventDefault();
    void run(() => load(code));
  }

  function decided(next: View, message: string) {
    setCode('');
    setView(next);
    setNotice(message);
  }

  return (
    <>
      <h1>Check payments</h1>
      <p>
        Open your bank app first. Approve only money you can see there. Approval adds the Credits
        at once and cannot be undone.
      </p>
      <form className="actions" onSubmit={search}>
        <input
          aria-label="Order code"
          placeholder="Find an order code"
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
        <button type="submit">Find</button>
        <button type="button" onClick={() => void run(() => load(''))}>
          Waiting orders
        </button>
      </form>
      <ErrorText>{loading.error}</ErrorText>
      <p role="status" className="notice">
        {notice}
      </p>
      {view === null && !loading.error && <p className="muted">Loading…</p>}
      {view?.orders.length === 0 && <p className="muted">No orders to show.</p>}
      {view?.orders.map((order) => (
        <OrderCard key={order.id} order={order} onDecided={decided} />
      ))}

      <h2>Decisions</h2>
      {view?.reviews.length === 0 && <p className="muted">Nothing decided yet.</p>}
      <ul className="rows">
        {view?.reviews.map((review) => (
          <li key={review.id} className="row">
            <span>
              {review.decision === 'approved' ? 'Approved' : 'Rejected'} {review.code},{' '}
              {count(review.amountVnd)} VND
              <span className="muted small block">
                {review.email}. By {review.source === 'sepay' ? 'SePay' : review.adminEmail},{' '}
                {when.format(review.createdAt * 1000)}
                {review.bankReference &&
                  `. Bank code ${review.bankReference}, received ${count(review.receivedVnd ?? 0)} VND`}
                {review.note && `. ${review.note}`}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

function OrderCard(props: { order: AdminOrder; onDecided: (view: View, message: string) => void }) {
  const { order, onDecided } = props;
  const [received, setReceived] = useState('');
  const [reference, setReference] = useState('');
  const [seen, setSeen] = useState(false);
  const [reason, setReason] = useState('');
  const action = useAction();
  const path = `/admin/payments/${encodeURIComponent(order.id)}`;

  function approve(event: FormEvent) {
    event.preventDefault();
    void action.run(async () => {
      const view = await api<View>(`${path}/approve`, 'POST', {
        confirm: seen,
        receivedVnd: Number(received),
        bankReference: reference,
      });
      onDecided(view, `${count(order.credits)} Credits added for ${order.code}.`);
    });
  }

  function reject() {
    if (!confirm(`Reject ${order.code}?`)) return;
    void action.run(async () => {
      const view = await api<View>(`${path}/reject`, 'POST', { reason });
      onDecided(view, `${order.code} rejected.`);
    });
  }

  return (
    <div className="panel">
      <h3>{order.code}</h3>
      <p>
        <strong>{count(order.amountVnd)} VND</strong> for {count(order.credits)} Credits
        <span className="muted small block">
          {order.email}. Created {when.format(order.createdAt * 1000)}.{' '}
          {order.claimedAt
            ? `Buyer marked it paid ${when.format(order.claimedAt * 1000)}.`
            : 'Buyer has not marked it paid.'}
          {!order.accountActive && ' The account is closed.'}
        </span>
      </p>
      {order.status === 'paid' ? (
        <p className="state on">Already approved</p>
      ) : (
        <>
          {order.status === 'rejected' && (
            <p className="state off">Rejected. Approve it only if the money did arrive.</p>
          )}
          <form onSubmit={approve}>
            <label className="field">
              <span>Amount received (VND)</span>
              <input
                inputMode="numeric"
                pattern="[0-9]+"
                value={received}
                onChange={(event) => setReceived(event.target.value.replace(/\D/g, ''))}
                required
              />
            </label>
            <label className="field">
              <span>Bank transaction code</span>
              <input
                value={reference}
                onChange={(event) => setReference(event.target.value)}
                minLength={4}
                maxLength={64}
                required
              />
              <small>From your bank statement. It stops one transfer being counted twice.</small>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={seen}
                onChange={(event) => setSeen(event.target.checked)}
              />
              <span>I see this money in my bank account</span>
            </label>
            <button type="submit" className="button" disabled={action.busy || !seen}>
              Approve
            </button>
          </form>
          {order.status === 'pending' && (
            <>
              <label className="field">
                <span>Reason for rejecting (the buyer sees it)</span>
                <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
              </label>
              <button
                type="button"
                className="danger"
                disabled={action.busy || !reason.trim()}
                onClick={reject}
              >
                Reject
              </button>
            </>
          )}
        </>
      )}
      <ErrorText>{action.error}</ErrorText>
    </div>
  );
}
