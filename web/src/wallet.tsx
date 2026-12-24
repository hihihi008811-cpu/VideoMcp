import { useCallback, useEffect, useState } from 'react';
import type { Wallet } from '../../shared/credits';
import { api, errorText } from './api';

export function useWallet() {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try {
      setWallet((await api<{ wallet: Wallet }>('/credits')).wallet);
      setError('');
    } catch (failure) {
      setError(errorText(failure));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { wallet, error, reload, setWallet };
}

/**
 * Counts down from the server's figure using elapsed time, so a wrong phone clock
 * does not matter. Calls onDone when the reset arrives.
 */
function useCountdown(wallet: Wallet, onDone: () => void): number {
  const [left, setLeft] = useState(wallet.resetsInSeconds);
  // Restarts whenever a new wallet arrives, even if the number of seconds repeats.
  useEffect(() => {
    const seconds = wallet.resetsInSeconds;
    const end = Date.now() + seconds * 1000;
    let timer = 0;
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setLeft(remaining);
      if (remaining === 0) {
        clearInterval(timer);
        onDone();
      }
    };
    setLeft(seconds);
    timer = window.setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [wallet, onDone]);
  return left;
}

const two = (value: number) => String(value).padStart(2, '0');

export const count = (value: number) => value.toLocaleString('en-US');

export function Balances({ wallet, onReset }: { wallet: Wallet; onReset: () => void }) {
  const left = useCountdown(wallet, onReset);
  const time = `${Math.floor(left / 3600)}:${two(Math.floor(left / 60) % 60)}:${two(left % 60)}`;
  return (
    <div className="balances panel">
      <div>
        <p className="amount">
          <strong>{count(wallet.daily)}</strong> Daily Credits
        </p>
        <meter
          min={0}
          max={Math.max(wallet.dailyAllowance, 1)}
          value={wallet.daily}
          aria-label={`${wallet.daily} of ${wallet.dailyAllowance} Daily Credits left`}
        />
        {wallet.eligible ? (
          <p className="muted small">
            Back to {count(wallet.dailyAllowance)} in <span className="clock">{time}</span>{' '}
            (midnight, Vietnam time)
          </p>
        ) : (
          <p className="muted small">
            Daily Credits are not active on this account. They start after your first top-up.
          </p>
        )}
        {wallet.freeLeft < wallet.daily && (
          <p className="small">
            Free capacity is running out today: only {count(wallet.freeLeft)} Daily Credits can be
            spent.
          </p>
        )}
      </div>
      <div>
        <p className="amount">
          <strong>{count(wallet.purchased)}</strong> Purchased Credits
        </p>
        <p className="muted small">Do not expire at midnight. Used after Daily Credits.</p>
      </div>
    </div>
  );
}
