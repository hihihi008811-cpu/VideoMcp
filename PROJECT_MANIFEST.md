# Project manifest

Last updated: 2026-12-27

## Current phase

Phase 5 (voice generator) and manual QR payments: deployed by the owner on 2026-12-26.
Emotion tags, auto tag, Gemini voices and the voice file pass-through were added on
2026-12-27. **Not tried with a real Gemini, Google or FPT key, and Piper speech not yet
confirmed on a real phone.**

## VPS acquisition policy

Set by the owner on 2026-12-24. It overrides any earlier "rent at 40 customers" idea.

1. Do **not** rent or buy a server because one month reaches 40 paying customers.
2. Require **4 to 5 consecutive months** of stable demand, averaging about **20 to 40 paying
   customers** a month.
3. Before acquiring one, verify recurring revenue, real rendering demand, operating costs,
   and cash reserves covering at least **2 to 3 months** of server cost.
4. An **admin-only "VPS readiness" page** shows monthly paying customers, revenue,
   expenses, render demand and reserve funds.
5. Meeting the thresholds only produces a **recommendation**. Never buy or rent
   automatically.
6. Until a server is manually approved **and** provisioned, heavy FFmpeg rendering stays
   **disabled**.
7. Keep the MCP infrastructure at **0 VND** on Cloudflare's free services where possible.
8. Payments stay **bank QR**, approved by an admin (owner's change of 2026-12-25). SePay's
   webhook may be added later. **Never PayOS.**

### How the app applies it

All conditions are judged on the last complete Vietnam calendar months. Admin accounts are
never counted.

| Condition | Default | Where to change it |
| --- | --- | --- |
| Months judged | 4 | `vps_required_months` (4 or 5) |
| Average paying customers | at least 20 | `vps_min_average_customers` (not below 20) |
| Every single month | at least 15 customers | `vps_min_month_customers` |
| Recurring revenue | sales every month, 30% of buyers returning | `vps_min_returning_percent` |
| Costs | average revenue ≥ average expenses + server cost | Server cost on the page (1,200,000 VND) |
| Render demand from paying customers | 100 minutes a month on average, some every month | `vps_min_render_minutes` |
| Cash reserve | 3 months of server cost, recorded in the last 45 days | `vps_reserve_months` (2 or 3) |

The floor of 15, the 30% returning share and the 100 minutes are **our own reading** of
"stable", "recurring" and "actual demand". Confirm or change them. The settings are rows in
`app_settings`.

"Revenue covers costs" is the hardest one. At 1.2 million VND a month for the server, 20
customers must spend more than 60,000 VND each a month on average (40 customers: more than
30,000), plus their share of other expenses.

Rendering is off through `rendering_enabled = 0`. The database refuses to set it to 1
without a standing approval, and refuses to hold Credits for server work while it is off.
No code in this version sets it to 1: that step belongs to phase 7, when a server exists.

## Verified

- 92 automated tests pass on the real SQL and migrations (Node's SQLite), including upgrading
  a database with existing orders.
- A scripted phone-sized browser run passed against the real app code: library set-up, top-up,
  admin approval, paid speech, speech on the device, spending switch and Claude approval screen.
  Providers, CDNs and the ONNX runtime were stand-ins; the phonemizer was a local build.
- A separate agent reviewed the payment, Credit and Claude spending code. Its findings were
  fixed, except the two listed under known issues (mistyped bank code; late payment).
- The type check passed with stand-in types for Cloudflare and React.

## Not verified

- No run on real Cloudflare Workers or D1; `wrangler` was never run. CPU time was not
  measured there. Syncing about 1,500 voices took about 6 ms warm and 32 ms cold in Node; the
  free plan allows 10 ms.
- No request to Google Cloud or FPT.AI. Their adapters follow the documentation.
- **No real Piper model has been run.** Sound quality, Vietnamese pronunciation, memory use
  and speed on a phone are unknown.
- The sizes of the real voice lists were not counted.
- **Not connected from the real Claude app.** No real bank transfer.
- The type check with real types runs in the GitHub workflow.
- Tests used Hono 4.13.18, React 19.2.8, `@modelcontextprotocol/server` 2.3.1, zod 4.6.7,
  esbuild 0.28.2, TypeScript 6.0.3 and tsx 4.23.12.
- The sign-in code has had **no independent review**.

## Completed

- Phase 1: configuration, unpack workflow, `migrations/0001` to `0004`, sign-in, projects,
  settings, deploy script.
- Phase 2: `migrations/0005`, Credit engine, wallet and usage pages.
- Phase 3: `migrations/0006`, SePay top-up and webhook, repriced Credits.
- Phase 4: `migrations/0007`, OAuth server (`worker/src/lib/oauth.ts`), `/mcp`
  (`worker/src/routes/mcp.ts`, `worker/src/mcp/server.ts`), approval and connection pages,
  tools `service_status`, `get_credit_balance`, `estimate_cost`, `project_list`,
  `project_create`, `render_request`.
- VPS policy: render gate, demand records, `worker/src/lib/vps.ts`, `/admin/vps`.
- Phase 5: `migrations/0009`, `worker/src/lib/voice/`, `/voice`, `/admin/voices`, the device
  engine in `web/public/engine/`, tools `voice_list`, `voice_preview`, `voice_generate`.
- Emotion tags: `shared/emotions.ts`, `migrations/0010` (Gemini), `worker/src/lib/voice/files.ts`.
- Manual payments: `migrations/0008`, approval in `worker/src/lib/payments.ts`,
  `/admin/payments`.

## Pending

| Phase | Work |
| --- | --- |
| 6 | R2 uploads, signed links, inspection, transcription, analyzer page |
| 7 | Render worker, queues, timeline editor, jobs page. **Server only under the policy above** |
| 8 | Director workflow and confirmation step |
| 9 | Security review, general admin tools, end-to-end tests, final docs |

Phase 6 may need paid services or a payment method on Cloudflare. Check that against rule 7
before starting it. **Retention periods and storage plans are not decided: ask the owner.**

## Dependencies

Runtime: `hono`, `react`, `react-dom`, `@modelcontextprotocol/server`, `zod`.
Development: `typescript`, `esbuild`, `tsx`, `wrangler`, `@cloudflare/workers-types`,
`@modelcontextprotocol/client`, `@types/*`. Loaded by the browser for Piper only:
onnxruntime-web 1.18.0 (cdnjs), `@diffusionstudio/piper-wasm` 1.0.0 (jsDelivr), models from
Hugging Face. Services: GitHub, Cloudflare Workers and D1, a bank account; optionally Google
Cloud Text-to-Speech and FPT.AI.

## Known issues and open decisions

- Prices for analysis and cuts are estimates. Voice prices rest on Google's list prices.
- **To confirm with the owner:** Piper speech is free (0 Credits); paid audio is kept one hour;
  Claude may spend only after a switch in Settings.
- Licences: many Piper models build on the research-only Lessac recordings; FPT.AI's terms for
  reselling audio were not found; espeak-ng is GPL-3.0.
- The "about 2,000 voices" target needs Piper switched on (about 1,500 speakers, many of them
  similar English voices) and/or a Google key. The library ships empty.
- A mistyped bank code is not recognised as a repeat: the admin's check is the real guard.
- An order older than 30 minutes can still be paid and approved, on purpose.
- The admin gets no notification of new payments.
- Render demand is what people say they want, not what they would pay for. Only paying
  customers' minutes count, one entry per person, day and resolution (60 minutes at most).
- Expenses and reserve are typed in by the admin; the app cannot check them with a bank.
- "Recurring" means returning buyers: there are no subscriptions.
- Deleting an account removes its render requests, so demand history can shrink.
- Anyone can register an OAuth client, but only with Claude's callback or a local address.
- With automatic crediting on, a delivery SePay gives up on is not credited automatically.
- Wrong, duplicate and excess transfers need a manual refund. Do not edit balances by hand.
- Selling prepaid Credits may carry tax, invoicing and refund duties. Not researched.
- Network-based eligibility can affect real users who share a mobile network address.
- A few heavy users can use up the shared free budget for that day.
- **No email verification or password reset.**
- History cursors reveal roughly how many records exist across all users.
- Minimum password length is checked only in the browser.
- Someone who knows an email can trigger that account's 15-minute sign-in limit.
- Account deletion must also erase R2 files once uploads exist (phase 6).
- Fonts load from Google Fonts; QR images load from vietqr.app.
