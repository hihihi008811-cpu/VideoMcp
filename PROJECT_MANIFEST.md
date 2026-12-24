# Project manifest

Last updated: 2026-12-24

## Current phase

Phase 2 (Credit wallet): code complete, **not deployed or run on Cloudflare**.

## Verified

- 35 automated tests pass on the real SQL and migrations (Node's SQLite), including
  parallel spending, repeated requests, refunds across midnight and 3,000 random
  operations with the ledger checked against balances.
- The website builds, and scripted phone-browser runs of the phase 1 and 2 screens passed.

## Not verified

- No run on real Cloudflare Workers or D1, and `wrangler` was never run.
- The type check used temporary stand-in types for Cloudflare and React. The GitHub
  workflow runs the real one and has not been run.
- No lock file yet. Tests used Hono 4.13.18, React 19.2.8, esbuild 0.28.2,
  TypeScript 6.0.3 and tsx 4.23.12.
- **No independent review of the Credit engine.** One was started but stopped at a usage
  limit. Do it before real payments go live.

## Completed

- Phase 1: configuration, unpack workflow, `migrations/0001` to `0004`, sign-in,
  projects, account settings and deletion, website, deploy script, docs.
- Phase 2: `migrations/0005_credit_engine.sql`, `shared/credits.ts`,
  `worker/src/lib/credits.ts` and `vietnamTime.ts`, `worker/src/routes/credits.ts`,
  `web/src/wallet.tsx`, `history.tsx`, `pages/WalletPage.tsx`, `pages/Usage.tsx`,
  dashboard balances and countdown, `tests/credits.test.ts`.

## Pending

| Phase | Work |
| --- | --- |
| 3 | PayOS orders, QR, signed webhook, top-up and payment history pages |
| 4 | OAuth server, `/mcp` endpoint, connection page, first MCP tools |
| 5 | Voice provider research and licensing, adapters, library and generator pages |
| 6 | R2 uploads, signed links, inspection, transcription, keyframes, analyzer page |
| 7 | FFmpeg render server, queues, timeline editor, jobs page |
| 8 | Director workflow and confirmation step |
| 9 | Security review, admin dashboard, end-to-end tests, final docs |

## Dependencies

Runtime: `hono`, `react`, `react-dom`.
Development: `typescript`, `esbuild`, `tsx`, `wrangler`, `@cloudflare/workers-types`,
`@types/*`. Services: GitHub, Cloudflare Workers and D1.

Later: Cloudflare R2 and Queues, a render server (paid), a PayOS merchant account.

## Known issues and open decisions

- Nothing spends Credits yet. Reserve, capture and release are exercised only by tests
  until jobs exist.
- **No email verification or password reset.** A forgotten password cannot be recovered.
- **Free-credit abuse.** One person can register several emails. Set `INVITE_CODE`, or add
  email verification.
- **Free-credit cost.** 100 Credits a day is worth 1,000 VND at the smallest pack rate,
  about 30,000 VND a month per active account. Check against real render costs.
- Phase 3 must handle a payment that arrives after its account was deleted.
- History cursors reveal roughly how many records exist across all users.
- Minimum password length is checked only in the browser.
- Someone who knows an email can trigger that account's 15-minute sign-in limit.
- Account deletion must also erase R2 files once uploads exist (phase 6).
- Fonts load from Google Fonts.
