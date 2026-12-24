import { useEffect, useState } from 'react';
import type { LedgerEntry, UsageEntry } from '../../shared/credits';
import { api } from './api';
import { ErrorText } from './components';
import { useAction } from './hooks';

interface Entries {
  '/credits/history': LedgerEntry;
  '/credits/usage': UsageEntry;
}

interface Row {
  title: string;
  detail: string;
  amount: string;
  at: number;
}

export const when = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

/** A newest-first list that loads one page at a time. */
export function History<P extends keyof Entries>(props: {
  path: P;
  empty: string;
  row: (entry: Entries[P]) => Row;
}) {
  const [entries, setEntries] = useState<Entries[P][] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const action = useAction();
  const { run } = action;

  useEffect(() => {
    void run(async () => {
      const page = await api<{ entries: Entries[P][]; next: number | null }>(props.path);
      setEntries(page.entries);
      setNext(page.next);
    });
  }, [props.path, run]);

  function more() {
    void run(async () => {
      const page = await api<{ entries: Entries[P][]; next: number | null }>(
        `${props.path}?before=${next}`,
      );
      setEntries((shown) => [...(shown ?? []), ...page.entries]);
      setNext(page.next);
    });
  }

  return (
    <>
      <ErrorText>{action.error}</ErrorText>
      {entries === null && !action.error && <p className="muted">Loading…</p>}
      {entries?.length === 0 && <p className="muted">{props.empty}</p>}
      <ul className="rows">
        {entries?.map((entry) => {
          const row = props.row(entry);
          return (
            <li key={entry.seq} className="row">
              <span>
                {row.title}
                <span className="muted small block">
                  {row.detail}, {when.format(row.at * 1000)}
                </span>
              </span>
              <span className="clock">{row.amount}</span>
            </li>
          );
        })}
      </ul>
      {next !== null && (
        <p>
          <button type="button" onClick={more} disabled={action.busy}>
            Show older
          </button>
        </p>
      )}
    </>
  );
}
