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
      <h2>Credits</h2>
      <p>
        Every account has 100 Daily Credits. They return to 100 at midnight Vietnam time and unused
        ones are not saved. Daily Credits are spent before Purchased Credits. If a job fails, its
        Credits are returned; Daily Credits from an earlier day are not. You can set a daily
        spending limit on the Credits page.
      </p>
      <h2>Connecting Claude</h2>
      <p>
        Not available yet. In phase 4 this site will provide a connector address that you add in
        Claude's connector settings and approve by signing in here.
      </p>
      <h2>Your data</h2>
      <p>
        The site stores your name, email, a keyed hash derived from your password and your projects.
        You can delete your account in Settings. After
        deletion a scrambled fingerprint of your email is kept for up to two days, so that signing up
        again cannot refill that day's Credits.
      </p>
      <h2>Build progress</h2>
      <FeatureList features={FEATURES} />
    </>
  );
}
