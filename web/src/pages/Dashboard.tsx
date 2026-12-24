import { FEATURES, type User } from '../../../shared/api';
import { ErrorText, FeatureList, Shape } from '../components';
import { useProjects } from '../hooks';
import { Link } from '../router';

export function Dashboard({ user }: { user: User }) {
  const { projects, error } = useProjects();
  return (
    <>
      <h1>Hello, {user.displayName}</h1>
      <p>
        <Link to="/projects" className="button">
          New project
        </Link>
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
      <p className="muted">Credits and jobs appear here once their phases are built.</p>
      <FeatureList features={FEATURES} />
    </>
  );
}
