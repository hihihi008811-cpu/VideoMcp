import { FEATURES } from '../../../shared/api';
import { FeatureList } from '../components';

export function Docs() {
  return (
    <>
      <h1>Documentation</h1>
      <h2>Using this build</h2>
      <p>
        Create an account, then make a project and pick its shape. You can rename or delete projects
        at any time.
      </p>
      <h2>Connecting Claude</h2>
      <p>
        Not available yet. In phase 4 this site will provide a connector address that you add in
        Claude's connector settings and approve by signing in here.
      </p>
      <h2>Your data</h2>
      <p>
        The site stores your name, email, a keyed hash derived from your password and your projects.
        You can delete your account in Settings.
      </p>
      <h2>Build progress</h2>
      <FeatureList features={FEATURES} />
    </>
  );
}
