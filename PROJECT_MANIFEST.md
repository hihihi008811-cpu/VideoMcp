# Project manifest

Last updated: 2026-12-24

## Current phase

Phase 3 (SePay top-up and repriced Credits): code complete, **not deployed, and not tried
against real SePay**.

## Verified

- 46 automated tests pass on the real SQL and migrations (Node's SQLite), including
  forged, altered, old and repeated webhooks, a payment failing half way, and the free
  limits.
- The website builds. Scripted phone-browser runs passed for phases 1 to 3, with a test
  webhook standing in for SePay and a placeholder for the QR image.
- Rendering time was measured with FFmpeg (see `docs/PRICING.md`).

## Not verified

- No run on real Cloudflare Workers or D1; `wrangler` was never run.
- No real SePay delivery or bank transfer. The signature format follows SePay's developer
  documentation.
- The type check used temporary stand-in types for Cloudflare and React. The GitHub
  workflow runs the real one.
- No lock file. Tests used Hono 4.13.18, React 19.2.8, esbuild 0.28.2, TypeScript 6.0.3
  and tsx 4.23.12.
- **No independent review of the Credit or payment code.** Do it before taking real money
  from the public.

## Completed

- Phase 1: configuration, unpack workflow, `migrations/0001` to `0004`, sign-in, projects,
  settings, deploy script.
- Phase 2: `migrations/0005`, Credit engine, wallet and usage pages.
- Phase 3: `migrations/0006_economy_sepay.sql`, `shared/payments.ts`,
  `worker/src/lib/sepay.ts` and `payments.ts`, `worker/src/routes/payments.ts`,
  `web/src/pages/TopUp.tsx` and `Payments.tsx`, `tests/payments.test.ts`,
  `docs/PRICING.md`. SePay replaces the originally planned payment provider.

## Pending

| Phase | Work |
| --- | --- |
| 4 | OAuth server, `/mcp` endpoint, connection page, first MCP tools |
| 5 | Voice provider research and licensing, adapters, library and generator pages |
| 6 | R2 uploads, signed links, inspection, transcription, keyframes, analyzer page |
| 7 | FFmpeg render server, queues, timeline editor, jobs page |
| 8 | Director workflow and confirmation step |
| 9 | Security review, admin dashboard, end-to-end tests, final docs |

## Dependencies

Runtime: `hono`, `react`, `react-dom`.
Development: `typescript`, `esbuild`, `tsx`, `wrangler`, `@cloudflare/workers-types`,
`@types/*`. Services: GitHub, Cloudflare Workers and D1, SePay with a bank account.
Later: Cloudflare R2 and Queues, a paid render server.

## Known issues and open decisions

- Nothing spends Credits yet. Prices for voices, analysis and cuts are estimates.
- If SePay gives up retrying a failed delivery, that payment is not credited automatically.
- Wrong, duplicate and excess transfers need a manual refund. No admin screen until
  phase 9. Do not edit balances by hand.
- Selling prepaid Credits may carry tax, invoicing and refund-policy duties. Not researched.
- Network-based eligibility can affect real users who share a mobile network address;
  raise `eligible_signups_per_ip` if so.
- A few heavy users can use up the shared free budget for that day.
- **No email verification or password reset.**
- Migration 0006 replaces the price table, so earlier manual price edits are overwritten.
- History cursors reveal roughly how many records exist across all users.
- Minimum password length is checked only in the browser.
- Someone who knows an email can trigger that account's 15-minute sign-in limit.
- Account deletion must also erase R2 files once uploads exist (phase 6).
- Fonts load from Google Fonts; QR images load from vietqr.app.
