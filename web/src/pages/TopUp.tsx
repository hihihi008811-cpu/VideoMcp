import { useCallback, useEffect, useState } from 'react';
import type { CreditPackage, Order } from '../../../shared/payments';
import { api } from '../api';
import { ErrorText } from '../components';
import { useAction } from '../hooks';
import { Link } from '../router';
import { count } from '../wallet';

interface Info {
  configured: boolean;
  packages: CreditPackage[];
}

export function TopUp() {
  const [info, setInfo] = useState<Info | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const action = useAction();
  const { run } = action;

  const load = useCallback(async (id: string) => {
    const data = await api<{ order: Order }>(`/payments/orders/${encodeURIComponent(id)}`);
    setOrder(data.order);
  }, []);

  // The order id stays in the address: phones often reload the page after the banking app.
  useEffect(() => {
    void run(async () => {
      setInfo(await api<Info>('/payments'));
      const id = new URLSearchParams(location.search).get('order');
      if (id) await load(id);
    });
  }, [run, load]);

  const waiting = order?.status === 'pending' ? order.id : null;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load(waiting).catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [waiting, load]);

  function buy(packageId: string) {
    void run(async () => {
      const data = await api<{ order: Order }>('/payments/orders', 'POST', { packageId });
      history.replaceState(null, '', `/topup?order=${data.order.id}`);
      setOrder(data.order);
    });
  }

  function back() {
    history.replaceState(null, '', '/topup');
    setOrder(null);
  }

  return (
    <div className="narrow">
      <h1>Top up</h1>
      <ErrorText>{action.error}</ErrorText>
      {!info && !action.error && <p className="muted">Loading…</p>}
      {info && !order && (
        <>
          <p className="muted">
            Pay by bank transfer with a VietQR code. Purchased Credits do not expire at midnight.
          </p>
          {!info.configured && <p>Top-up is not set up on this site yet.</p>}
          <ul className="rows">
            {info.packages.map((pack) => (
              <li key={pack.id} className="row">
                <span>
                  <strong>{count(pack.credits)} Credits</strong>
                  <span className="muted small block">{count(pack.amountVnd)} VND</span>
                </span>
                <button
                  type="button"
                  className="button"
                  aria-label={`Buy ${count(pack.credits)} Credits`}
                  disabled={!info.configured || action.busy}
                  onClick={() => buy(pack.id)}
                >
                  Buy
                </button>
              </li>
            ))}
          </ul>
          <p>
            <Link to="/payments">Payment history</Link>
          </p>
        </>
      )}
      {order && (
        <OrderPanel order={order} onBack={back} onCheck={() => void run(() => load(order.id))} />
      )}
    </div>
  );
}

function OrderPanel(props: { order: Order; onBack: () => void; onCheck: () => void }) {
  const { order, onBack, onCheck } = props;
  const transfer = order.transfer;

  if (order.status === 'paid') {
    return (
      <div className="panel" role="status">
        <h2>Payment received</h2>
        <p>{count(order.credits)} Credits were added to your account.</p>
        <p className="actions">
          <Link to="/wallet" className="button">
            See your Credits
          </Link>
          <button type="button" onClick={onBack}>
            Top up again
          </button>
        </p>
      </div>
    );
  }

  return (
    <>
      <h2>
        Transfer {count(order.amountVnd)} VND for {count(order.credits)} Credits
      </h2>
      <p role="status" className="notice">
        {order.status === 'pending'
          ? 'Waiting for your transfer…'
          : 'This order is over 30 minutes old. If you already paid, it will still be credited.'}
      </p>
      {transfer ? (
        <>
          <img className="qr" src={transfer.qrUrl} alt="VietQR code for this payment" />
          <p>
            <a href={`${transfer.qrUrl}&download=true`}>Save the QR image</a> to open it in your
            banking app on this phone.
          </p>
          <ul className="rows">
            <Detail label="Bank" value={transfer.bank} />
            <Detail label="Account number" value={transfer.account} copy={transfer.account} />
            {transfer.accountName && <Detail label="Account name" value={transfer.accountName} />}
            <Detail
              label="Amount"
              value={`${count(order.amountVnd)} VND`}
              copy={String(order.amountVnd)}
            />
            <Detail label="Transfer note" value={transfer.content} copy={transfer.content} />
          </ul>
          <p>Keep the transfer note exactly. Without it the payment cannot be matched to you.</p>
        </>
      ) : (
        <p>Payment details are unavailable because top-up is not set up.</p>
      )}
      <p className="actions">
        <button type="button" onClick={onCheck}>
          Check now
        </button>
        <button type="button" onClick={onBack}>
          Choose another package
        </button>
      </p>
    </>
  );
}

function Detail({ label, value, copy }: { label: string; value: string; copy?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <li className="row">
      <span>
        <span className="muted small block">{label}</span>
        <strong>{value}</strong>
      </span>
      {copy && (
        <button
          type="button"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={() =>
            navigator.clipboard.writeText(copy).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      )}
    </li>
  );
}
