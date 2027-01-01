import { FEATURES, type User } from '../../../shared/api';
import { ErrorText, FeatureList, Shape } from '../components';
import { useProjects } from '../hooks';
import { Link } from '../router';
import { Balances, useWallet } from '../wallet';

export function Dashboard({ user }: { user: User }) {
  const { projects, error } = useProjects();
  const { wallet, error: walletError, reload } = useWallet();
  return (
    <>
      <h1>Hello, {user.displayName}</h1>
      <ErrorText>{walletError}</ErrorText>
      {wallet && <Balances wallet={wallet} onReset={reload} />}
      <p className="actions">
        <Link to="/projects" className="button">
          New project
        </Link>
        <Link to="/topup" className="secondary">
          Top up
        </Link>
        <Link to="/wallet" className="secondary">
          Check prices
        </Link>
        <Link to="/connect" className="secondary">
          Connect Claude
        </Link>
        <Link to="/voice" className="secondary">
          Make a voice
        </Link>
        <Link to="/videos" className="secondary">
          Analyse a video
        </Link>
        {user.role === 'admin' && (
          <>
            <Link to="/admin/users" className="secondary">
              Users
            </Link>
            <Link to="/admin/payments" className="secondary">
              Check payments
            </Link>
            <Link to="/admin/voices" className="secondary">
              Voice setup
            </Link>
            <Link to="/admin/vps" className="secondary">
              VPS readiness
            </Link>
            <Link to="/admin/storage" className="secondary">
              Video storage
            </Link>
          </>
        )}
      </p>

      <h2>Recent projects</h2>
      <ErrorText>{error}</ErrorText>
      {projects === null && !error && <p className="muted">Loading…</p>}
      {projects?.length === 0 && <p className="muted">No projects yet. Create your first one.</p>}
      <ul className="rows">
        {projects?.slice(0, 5).map((project) => (
          <li key={project.id} className="row">
            <span className="title">
              <Shape ratio={project.aspectRatio} />
              {project.name}
            </span>
            <span className="muted">{project.aspectRatio}</span>
          </li>
        ))}
      </ul>

      <h2>Build progress</h2>
      <p className="muted">Video rendering is off until the studio has a render server.</p>
      <FeatureList features={FEATURES} />
    </>
  );
}
