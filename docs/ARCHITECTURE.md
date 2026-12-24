# Architecture

```
 Phone browser ─┐                        ┌─ D1: accounts, projects, credits, jobs
                ├─► Cloudflare Worker ───┼─ R2: video, audio, exports   (phase 6)
 Claude ────────┘   website + API        └─ Queues                      (phase 7)
   (Remote MCP,     + OAuth + /mcp                 │
    phase 4)                                       ▼
                                      Render server with FFmpeg and AI models
                                      (separate machine, phases 5 to 7)
```

Only the website and API exist today.

## Decisions made now

- **One Worker serves the site and API** on one address, so no cross-site setup.
- **Password hashing runs in the browser** (PBKDF2, 600,000 rounds) because the free
  Workers plan allows 10 ms of CPU per request. The server stores an HMAC of the result
  using `AUTH_PEPPER`.
- **Claude will sign in with OAuth 2.1.** Claude custom connectors use OAuth for
  per-user accounts; pasted personal tokens are not a general option. So VideoMCP must
  be its own OAuth server (registration, PKCE, refresh). Tables are in migration 0004.
- **Balances are protected in the database**: non-negative checks and an append-only
  ledger.
- **Every Credit change is one D1 batch**, which is one transaction. Conditions are inside
  the SQL, so two requests cannot both spend the same Credits.
- **Jobs reserve, then capture or release.** These are server functions in
  `worker/src/lib/credits.ts`; no web endpoint can add or refund Credits.
- **Daily Credits reset on first use** each Vietnam calendar day; no midnight timer.
- **Payments are bank transfers reported by SePay.** Each order has a unique transfer note.
  The webhook is HMAC-signed, every step can be repeated safely, and one bank transaction
  can pay for only one order.
- **Deleted accounts are anonymised**, not removed, so financial records stay intact.

## Planned design (not built)

- **Uploads** go from the website straight to R2 with signed URLs. Claude refers to
  videos by asset ID; video files do not pass through the chat.
- **Rendering**: the render server pulls jobs from a queue. Jobs are typed operations
  (cut, resize, subtitle), turned into FFmpeg argument lists. No shell, no user commands.
- **Claude is the vision model and writer.** MCP tools can return images, so
  `video_keyframes` can hand frames to Claude to look at, and Claude writes scripts and
  storyboards itself. The server then needs no paid language or vision model for these.
- **Voices**: one adapter per provider feeds the registry. A voice is listed only when
  its provider reports it and its license has been reviewed.
