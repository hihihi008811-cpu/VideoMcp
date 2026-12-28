import type { ReactNode } from 'react';
import type { Feature, Project, User } from '../../shared/api';
import { Link } from './router';

export function Field(props: {
  label: string;
  type?: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  minLength?: number;
  maxLength?: number;
  hint?: string;
}) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <input
        type={props.type ?? 'text'}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        autoComplete={props.autoComplete}
        minLength={props.minLength}
        maxLength={props.maxLength}
        required
      />
      {props.hint && <small>{props.hint}</small>}
    </label>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return children ? (
    <p className="error" role="alert">
      {children}
    </p>
  ) : null;
}

export function FeatureList({ features }: { features: Feature[] }) {
  return (
    <ul className="rows">
      {features.map((feature) => (
        <li key={feature.label} className="row">
          <span>{feature.label}</span>
          <span className={feature.available ? 'state on' : 'state'}>
            {feature.available ? 'Works now' : `Phase ${feature.phase}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A small outline in the project's real proportions. */
export function Shape({ ratio }: { ratio: Project['aspectRatio'] }) {
  return <span className={`shape r${ratio.replace(':', '-')}`} aria-hidden="true" />;
}

export function Layout({ user, children }: { user: User | null; children: ReactNode }) {
  return (
    <>
      <header className="top">
        <Link to={user ? '/dashboard' : '/'} className="brand">
          <span className="mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          VideoMCP
        </Link>
        {!user && (
          <nav aria-label="Account">
            <Link to="/login">Sign in</Link>
          </nav>
        )}
      </header>
      <main>{children}</main>
      {user && (
        <nav className="tabs" aria-label="Main">
          <Link to="/dashboard">Home</Link>
          <Link to="/projects">Projects</Link>
          <Link to="/videos">Videos</Link>
          <Link to="/voice">Voice</Link>
          <Link to="/wallet">Credits</Link>
          <Link to="/settings">Settings</Link>
        </nav>
      )}
    </>
  );
}
