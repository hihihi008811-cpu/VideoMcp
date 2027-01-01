# Project manifest

Last updated: 2027-01-01

## Current phase

**Phase 9 (security review, admin tools, end-to-end test, docs) is written and passes mock
tests; not yet deployed.** The owner put it before Phase 7 on 2027-01-01.

Phases 1 to 6, manual QR payments, emotion tags and Backblaze B2 storage are deployed.

## Phase 7, postponed

Owner, 2027-01-01: wanted when editing is built: cut and join clips, burn subtitles into the
picture, add a generated voice-over, reframe between 9:16 and 16:9. **How to render is not
decided:** on the person's phone (no cost), or on a VPS once the policy below allows one.

## Phase 9

- Three separate agents reviewed sign-in and the Claude connection, money and admin, and
  uploads, storage and voice. No serious finding. Fixed: one network could lock a person out
  of signing in; "Sign out everywhere" left Claude connected; the approval screen did not say
  Claude can see videos; a raw IP was stored for client registration; weak limits on the
  open OAuth endpoints; one account could use all voice previews; failed transcriptions could
  be retried without limit; the B2 sweep read only the first 100 unfinished uploads.
- Added: **Dashboard → Users** (`migrations/0013`, `worker/src/lib/admin.ts`).
- Checks: 165 automated tests, including one that follows a person from sign-up to account
  deletion on the B2 stand-in. A phone-sized browser run covered the user tools, the reset
  link, suspend and restore. Type check with stand-in types.
- **Not verified:** nothing of Phase 9 has run on real Cloudflare.

## Phase 6 decisions

Owner, 2026-12-27: files go to Cloudflare R2; files and results are deleted after **7 days**
(users can delete early); at most **15 minutes and 300 MB** a video; Storage Add-on plans are
to be proposed by us.

Our own choices, for the owner to confirm: 1 GB and 50 videos free per person; 9 GB for the
whole site; add-ons of 1 GB for 150 Credits and 3 GB for 400 Credits, each 30 days,
**switched off**; 45 minutes of transcription a day per person; key frames free because the
phone makes them (the 2 Credits a minute in the price table stays for a future server).

## Storage: Backblaze B2

Owner, 2026-12-29: B2 is the main store, through its S3-compatible API; keep a storage
adapter and the R2 code; do not copy R2 files; Gcore CDN is not part of this step.

- `worker/src/lib/storage/` (`r2.ts`, `b2.ts`, `sigv4.ts`, `selftest.ts`), `migrations/0012`.
- Download links are still the site's own signed `/api/files` links. No B2 presigned URL is
  used.
- Checks: 153 automated tests, of which the B2 ones use an in-memory stand-in that checks each
  signature; the signing also matches AWS's published examples. A phone-sized browser run used
  the stand-in. A separate agent reviewed the change; fixed: a large expiry batch could list
  the whole bucket, and one file that could not be deleted held back the others.
- **Run on real B2:** the storage test passed 9 of 9 (2026-12-31). The owner uploaded, played,
  transcribed and saved key frames of a video, and a 250 MB video was stored.
- **Not verified:** automatic deletion on B2 (the 250 MB video is due 2027-01-07 08:28
  Vietnam time); CPU time on real Workers.
- **Limits:** a row records `b2`, not the bucket, so `B2_BUCKET` must not change while videos
  are stored. With a video's store not configured, deleting it (and its owner's account) is
  refused, so that no file is left without a record. This also applies to R2 now. The cleanup
  takes 10 B2 videos an hour.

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

## Phase 6 checks

- 126 automated tests, with an in-memory bucket and speech model.
- A phone-sized browser run against the real app code: upload in two parts, transcript, key
  frames, seeking, download, delete, add-on refusal. Video was WebM; R2 and Whisper were
  stand-ins.
- A separate agent reviewed upload, links, Credits and deletion. Fixed: key frames ignored the
  site-wide limit; a hold could be left behind if a database write failed; deleting many videos
  asked the database once per video.

## Not verified

- **Phase 6 has never touched real R2 or Workers AI.** The shape of Whisper's answer (timed
  segments) and the wording of its "allowance used up" error come from documentation or memory;
  the code falls back to plain text if segments are missing.
- Reading a large video's sound on a real phone: memory use and time are unknown. MP4 and MOV
  were not tried in a real browser; the test browser cannot play H.264.
- Whether a 15 to 20 second chunk stays inside 10 ms of CPU on the free plan.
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
- Phase 6: `migrations/0011`, `shared/media.ts`, `worker/src/lib/media.ts`, `analysis.ts`,
  `storagePlans.ts`, `/videos`, `/video`, `/admin/storage`, tools `media_list`, `media_get`,
  `media_frames`.
- Manual payments: `migrations/0008`, approval in `worker/src/lib/payments.ts`,
  `/admin/payments`.

## Pending

| Phase | Work |
| --- | --- |
| 7 | Render worker, queues, timeline editor, jobs page. **Server only under the policy above** |
| 8 | Director workflow and confirmation step |

B2 and R2 stay free below 10 GB; the site stops at 9 GB (rule 7). R2 needs a payment card.

## Dependencies

Runtime: `hono`, `react`, `react-dom`, `@modelcontextprotocol/server`, `zod`.
Development: `typescript`, `esbuild`, `tsx`, `wrangler`, `@cloudflare/workers-types`,
`@modelcontextprotocol/client`, `@types/*`. Loaded by the browser for Piper only:
onnxruntime-web 1.18.0 (cdnjs), `@diffusionstudio/piper-wasm` 1.0.0 (jsDelivr), models from
Hugging Face. Services: GitHub, Cloudflare Workers, D1 and Workers AI, a bank account;
optionally Backblaze B2 or Cloudflare R2, Google Cloud Text-to-Speech, Gemini and FPT.AI.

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
- Wrong, duplicate and excess transfers need a manual refund or a Credit correction under
  **Users**. Do not edit balances by hand.
- Selling prepaid Credits may carry tax, invoicing and refund duties. Not researched.
- Network-based eligibility can affect real users who share a mobile network address.
- A few heavy users can use up the shared free budget for that day.
- **No email verification.** A forgotten password needs a link from an admin.
- History cursors reveal roughly how many records exist across all users.
- Minimum password length is checked only in the browser.
- Someone with three or more networks who knows an email can still use up its 15-minute
  sign-in limit.
- Registration tells whether an email already has an account. Hiding that needs email.
- **Claude's spending approval is Claude asking you.** The server cannot tell that you said
  yes; the Settings switch (off by default) and the daily limit are the real guards.
- An admin can approve an order they rejected earlier, on purpose.
- An admin can add Credits to any account, their own too. It is recorded.
- A suspended person's download links keep working until they expire (up to an hour).
- Video length, width and height are what the browser reports. A false length lowers the price
  but also limits how much sound is transcribed to that length plus 2 seconds.
- The rights tick box is the only check that a person may use a video.
- Files past their time are removed by an hourly job, so they can stay up to an hour longer;
  the site and links stop showing them at once.
- Fonts load from Google Fonts; QR images load from vietqr.app.
