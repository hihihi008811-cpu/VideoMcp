import { useEffect, useState } from 'react';
import type { Order } from '../../../shared/payments';
import { api } from '../api';
import { ErrorText } from '../components';
import { when } from '../history';
import { useAction } from '../hooks';
import { Link } from '../router';
import { count } from '../wallet';

const STATUS = {
  paid: 'Paid',
  pending: 'Waiting',
  expired: 'Not paid',
  review: 'Being checked',
  rejected: 'Rejected',
};

export function Payments() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const { error, run } = useAction();

  useEffect(() => {
    void run(async () => setOrders((await api<{ orders: Order[] }>('/payments')).orders));
  }, [run]);

  return (
    <>
      <h1>Payment history</h1>
      <ErrorText>{error}</ErrorText>
      {orders === null && !error && <p className="muted">Loading…</p>}
      {orders?.length === 0 && <p className="muted">No top-ups yet.</p>}
      <ul className="rows">
        {orders?.map((order) => (
          <li key={order.id} className="row">
            <span>
              {count(order.amountVnd)} VND for {count(order.credits)} Credits
              <span className="muted small block">
                {order.code}, {when.format(order.createdAt * 1000)}
              </span>
            </span>
            {order.status === 'paid' ? (
              <span className="state on">{STATUS.paid}</span>
            ) : (
              <Link to={`/topup?order=${order.id}`}>{STATUS[order.status]}</Link>
            )}
          </li>
        ))}
      </ul>
      <p>
        <Link to="/topup">Top up</Link>
      </p>
    </>
  );
}
