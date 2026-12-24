import { History } from '../history';
import { Link } from '../router';
import { count } from '../wallet';

const SOURCE = { web: 'Website', mcp: 'Claude', system: 'System' };

export function Usage() {
  return (
    <>
      <h1>Usage history</h1>
      <History
        path="/credits/usage"
        empty="Nothing has used Credits yet. Jobs that cost Credits arrive with voices and rendering."
        row={(entry) => ({
          title: entry.label,
          detail: SOURCE[entry.source],
          amount: count(entry.credits),
          at: entry.createdAt,
        })}
      />
      <p>
        <Link to="/wallet">Back to Credits</Link>
      </p>
    </>
  );
}
