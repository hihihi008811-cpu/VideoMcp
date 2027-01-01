# Architecture

```
 Phone browser ─┐                        ┌─ D1: accounts, projects, credits, jobs
                ├─► Cloudflare Worker ───┼─ B2 or R2: videos and key frames
 Claude ────────┘   website + API        ├─ Workers AI: speech to text
   (Remote MCP)     + OAuth + /mcp       └─ Queues                      (phase 7)
                                                   │
                                                   ▼
                                      Render server with FFmpeg and AI models
                                      (separate machine; only under the VPS policy)
```

Today the Worker, D1 and Workers AI are used, and a file store once the owner sets one up. No
server.

## Decisions made now

- **One Worker serves the site and API** on one address, so no cross-site setup.
- **Password hashing runs in the browser** (PBKDF2, 600,000 rounds) because the free
  Workers plan allows 10 ms of CPU per request. The server stores an HMAC of the result
  using `AUTH_PEPPER`.
- **Claude will sign in with OAuth 2.1.** Claude custom connectors use OAuth for
  per-user accounts; pasted personal tokens are not a general option. So VideoMCP must
  be its own OAuth server (registration, PKCE, refresh), in `worker/src/lib/oauth.ts`.
  Only Claude's callback and local addresses can be registered. Codes and tokens are stored
  as hashes; access tokens last an hour and refresh tokens rotate.
- **`/mcp` is stateless** and uses the official TypeScript SDK (`createMcpHandler`), so no
  Durable Object or session storage is needed. It serves current and newer protocol versions.
- **Tools only list what works.** None can buy Credits or delete. Only `voice_generate` can
  spend, and only after the person turns that on in Settings and confirms the price.
- **Rendering is gated in the database**, not only in code; see the
  [VPS policy](../PROJECT_MANIFEST.md#vps-acquisition-policy).
- **Balances are protected in the database**: non-negative checks and an append-only
  ledger.
- **Every Credit change is one D1 batch**, which is one transaction. Conditions are inside
  the SQL, so two requests cannot both spend the same Credits.
- **Jobs reserve, then capture or release.** These are server functions in
  `worker/src/lib/credits.ts`; no web endpoint can add or refund Credits.
- **Daily Credits reset on first use** each Vietnam calendar day; no midnight timer.
- **Payments are bank transfers approved by an admin.** Each order has a unique transfer note.
  Approval is one database batch; the bank transaction code is unique across orders; decisions
  go to an append-only history. The signed SePay webhook calls the same approval function, so
  turning it on later changes no billing code. It never overrules a rejection.
- **Voices: one adapter per provider** (`worker/src/lib/voice/providers.ts`). The library holds
  only voices a provider reports. Piper is listed from its model index and stays hidden until
  an admin accepts each model's licence.
- **Piper runs on the user's device**, in a sandboxed frame (`web/public/engine/`) with no
  access to the site's cookies or storage. It loads the ONNX runtime and the phonemizer from
  public CDNs at fixed versions. The phonemizer contains espeak-ng (GPL-3.0).
- **Emotion tags** are parsed by `shared/emotions.ts`, used by the browser and the Worker so
  both price the same text. Each engine gets its own form: directions for Gemini, SSML for
  Google Cloud, speed, pitch and volume per segment for Piper, plain words for FPT.AI.
- **Device voice files pass through the Worker** (`/api/voices/file/`), streamed from the one
  Piper repository, because some phones cannot fetch them from Hugging Face directly. The
  browser falls back to Hugging Face if that fails, and keeps the file once downloaded.
- **Gemini audio is uncompressed**, so those voices take at most 400 characters: the result
  must fit one database row.
- **Paid speech: reserve, make, save, capture.** A failure releases the hold. Audio can be read
  only after the charge is final. It is kept for one hour in D1 as a delivery buffer; an hourly
  job removes it and refunds abandoned holds.
- **Deleted accounts are anonymised**, not removed, so financial records stay intact.

- **The phone does the heavy part of analysis.** It reads the video's facts, cuts the sound
  into 12 to 20 second chunks at quiet moments, and picks pictures where the scene changes.
  The Worker only checks and stores, which fits the free plan's 10 ms of CPU.
- **Files are reached through one storage interface** (`worker/src/lib/storage/`): R2 through
  its binding, or Backblaze B2 through its S3-compatible API, with requests signed in the
  Worker (no SDK). `STORAGE_PROVIDER` picks the store for new uploads, and `assets.storage`
  records it for each video. Another S3-compatible store needs one more entry here.
- **B2 deletes every version.** A plain S3 delete only hides a B2 file, so the adapter lists
  the versions and removes each. Calls to B2 count against the free plan's 50 outside calls a
  run, so the hourly job takes 10 expired B2 videos at a time.
- **Uploads pass through the Worker in 8 MB parts** into a multipart upload, so the browser
  never gets storage keys and the bucket needs no CORS settings. Each part must have its exact length, and the
  finished file must start like a video. Nothing fetches a URL given by a user.
- **Downloads use signed links** (`/api/files/…`), good for an hour, made with a key derived
  from `AUTH_PEPPER`. Deleting or expiry ends them at once.
- **Transcript: hold, hear, capture.** Credits are held when it starts and taken when every
  chunk is in; no line is shown before. A chunk takes its place before the model is asked, so
  chunks sent together cannot exceed what was paid for.
- **Everything about a video is deleted together** after 7 days, or when the person says so
  or deletes their account.

## Accounts and admin tools

- **Password reset is by a link an admin makes.** There is no email service. The link works
  once, for an hour; only a hash of its token is stored, and the token sits after `#` so it is
  not sent in the address. It cannot be made for an admin account.
- **Suspending, or signing out everywhere, also disconnects Claude**: sessions, waiting
  approval codes and tokens end together.
- **Admin changes are recorded** in `admin_actions`, in the same batch as the change. Credit
  corrections are ledger entries of type `adjustment`, applied once per request, never below
  zero.
- **Sign-in limits:** 10 tries per network and email, 30 per email, 20 per network, each in 15
  minutes, so one network cannot lock a person out.

## Planned design (not built)

- Claude refers to videos by asset ID; video files do not pass through the chat.
- **Rendering**: the render server pulls jobs from a queue. Jobs are typed operations
  (cut, resize, subtitle), turned into FFmpeg argument lists. No shell, no user commands.
- **Claude is the vision model and writer.** `media_frames` already hands pictures to Claude,
  and `media_get` the transcript, so Claude writes scripts and storyboards itself. The server
  needs no paid language or vision model for these.
