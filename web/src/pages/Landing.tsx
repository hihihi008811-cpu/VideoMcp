import { FEATURES } from '../../../shared/api';
import { FeatureList } from '../components';
import { Link } from '../router';

export function Landing({ signedIn }: { signedIn: boolean }) {
  return (
    <>
      <h1 className="hero">A video studio you direct by talking to Claude.</h1>
      <p className="lead">
        This is an early build. You can create an account, set up projects, top up, make voices and
        check what jobs will cost. Editing and rendering are still being built.
      </p>
      <p>
        <Link to={signedIn ? '/dashboard' : '/register'} className="button">
          {signedIn ? 'Open dashboard' : 'Create account'}
        </Link>
      </p>

      <figure className="timeline">
        <div className="track video">
          <span>Opening</span>
          <span>Key moment</span>
          <span>Close</span>
        </div>
        <div className="track voice">
          <span>Vietnamese narration</span>
        </div>
        <div className="track subs">
          <span>Line 1</span>
          <span>Line 2</span>
          <span>Line 3</span>
          <span>Line 4</span>
        </div>
        <figcaption>An illustration of the planned timeline: picture, voice and subtitles.</figcaption>
      </figure>

      <h2>What works today</h2>
      <FeatureList features={FEATURES} />
    </>
  );
}
