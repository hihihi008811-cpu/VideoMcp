import { FEATURES } from '../../../shared/api';
import { FeatureList } from '../components';
import { Link } from '../router';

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
        Eligible accounts have 100 Daily Credits. They return to 100 at midnight Vietnam time and
        unused ones are not saved. Daily Credits are spent before Purchased Credits. If a job fails,
        its Credits are returned; Daily Credits from an earlier day are not. You can set a daily
        spending limit on the Credits page.
      </p>
      <p>
        To limit abuse, only the first few new accounts from one network get Daily Credits (others
        get them after a first top-up), commercial voices need Purchased Credits, and all users
        share a daily ceiling on free use.
      </p>
      <h2>Topping up</h2>
      <p>
        Choose a package, transfer the exact amount with the transfer note shown, then tap “I have
        transferred”. The site owner checks the money in their bank and approves the order. Credits
        are added only after approval. If you paid and nothing arrives, contact the site owner with
        your bank receipt and order code.
      </p>
      <h2>Voices</h2>
      <p>
        Open <Link to="/voice">Voice</Link>, choose a voice, write your text and generate. Some
        voices are made on your own phone: they are free and the text stays on the phone. Others
        come from a paid provider: your text is sent to it, and the price is shown on the button
        before you pay with Purchased Credits. If generation fails, the Credits are returned. Paid
        audio is kept for about an hour so you can download it again.
      </p>
      <p>
        Use voices only for content you have the right to make. Do not use them to pretend to be a
        real person or to mislead anyone. Some voice licences ask you to credit the source.
      </p>
      <h2>Connecting Claude</h2>
      <p>
        Open <Link to="/connect">Connect Claude</Link>, copy the connector address and add it as a
        custom connector at claude.ai. Claude then asks you to sign in here and choose Allow.
      </p>
      <p>
        Through this connection Claude can read your Credit balance and prices, list and create
        projects, search voices, and record that you want something rendered. It can spend Credits
        on voices only if you turn that on in Settings. It cannot buy Credits or delete anything.
      </p>
      <h2>Video rendering</h2>
      <p>
        Rendering is not available yet: it needs a paid server, which will be added only after
        demand has been steady for several months. You can register a render request at no cost
        from the price estimator or through Claude.
      </p>
      <h2>Your data</h2>
      <p>
        The site stores your name, email, a keyed hash derived from your password, your projects,
        any render requests, favorite and recent voices, paid audio for about an hour, payment
        records and hashed sign-in tokens for connected apps.
        You can delete your account in Settings. After
        deletion a scrambled fingerprint of your email is kept for up to two days, so that signing up
        again cannot refill that day's Credits. A scrambled fingerprint of your network address is kept
        for 30 days to limit free accounts.
      </p>
      <h2>Build progress</h2>
      <FeatureList features={FEATURES} />
    </>
  );
}
