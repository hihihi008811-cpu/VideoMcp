# Project manifest

Last updated: 2026-12-23

## Current phase

Phase 1 (foundation and authentication): code complete, **not yet deployed**.

## Verified

- 18 automated tests pass, running the real SQL and migrations on Node's SQLite.
- The website builds.
- A scripted run in a phone-sized Chromium passed: register with invite code, reload,
  create, rename and delete a project, change password, sign out, sign in, delete account.

## Not verified

- No run on real Cloudflare Workers or D1, and `wrangler` was never run.
- The type check passed only against temporary stand-in types for Cloudflare and React.
  The real check runs in the GitHub workflow.
- Packages were not installed from npm and there is no lock file yet. Tests used
  Hono 4.13.18, React 19.2.8, esbuild 0.28.2, TypeScript 6.0.3 and tsx 4.23.12.
- The GitHub workflow has not been run.

## Completed files

- Config: `package.json`, `tsconfig*.json`, `wrangler.jsonc`, `.gitignore`,
  `.node-version`, `.dev.vars.example`, `.github/workflows/unpack.yml`
- Database: `migrations/0001_core.sql` to `0004_oauth_mcp.sql` (all tables, including
  those later phases will use)
- Shared: `shared/api.ts`, `validation.ts`, `encoding.ts`, `kdf.ts`
- API: `worker/src/` (app, entry, env, routes: auth, projects, account, libraries)
- Website: `web/` (landing, sign-up, sign-in, dashboard, projects, settings, docs)
- Scripts and tests: `scripts/build.mjs`, `deploy.mjs`, `tests/`
- Docs: `README.md`, `docs/DEPLOY.md`, `docs/ARCHITECTURE.md`

## Pending

| Phase | Work |
| --- | --- |
| 2 | Wallet, daily reset, ledger, reservations, cost estimate, wallet and usage pages |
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

- **No email verification or password reset.** A forgotten password cannot be recovered.
  Needs an email service.
- **Free-credit abuse.** Before phase 2 goes public, require an invite code or verified
  email. Deleting and re-registering must not refill daily credits.
- **Free-credit cost.** 100 credits a day is worth 1,000 VND at the smallest pack rate,
  about 30,000 VND a month per active account. Check against real render costs.
- **Rounding.** Per-minute and per-1,000-character rates need a rule in phase 2
  (suggested: round each job up to a whole credit).
- Minimum password length is checked only in the browser.
- Someone who knows an email can trigger that account's 15-minute sign-in limit.
- Account deletion must also erase R2 files once uploads exist (phase 6).
- Fonts load from Google Fonts.
