# VideoMCP

An AI video studio that Claude controls through Remote MCP.

**Status: phase 6 of 9.** Accounts, projects, the Credit wallet, QR top-ups approved by an
admin, the Claude connection, the voice generator, video upload, transcripts and key frames
work in tests. Videos are kept in Backblaze B2 or Cloudflare R2. Not yet tried against a
real file store or Workers AI, or with a real paid voice provider. Editing and rendering are not built yet, and rendering stays off under the
[VPS policy](PROJECT_MANIFEST.md#vps-acquisition-policy).

- [Deploy from an Android phone](docs/DEPLOY.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Credit pricing and costs](docs/PRICING.md)
- [Project manifest](PROJECT_MANIFEST.md)

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Build and run locally with a local D1 database |
| `npm test` | API, database-rule and password-key tests |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Build the website into `dist/` |
| `npm run deploy` | Apply migrations and deploy (needs `D1_DATABASE_ID`; video storage: [DEPLOY.md](docs/DEPLOY.md), step 11) |

## Layout

```
web/         React website (mobile first, dark)
worker/src/  Hono API on Cloudflare Workers
shared/      Rules and types used by both
migrations/  D1 database schema
scripts/     Build and deploy
tests/       Tests over Node's built-in SQLite
```

## API

| Method and path | Purpose |
| --- | --- |
| `GET /api/health`, `GET /api/status` | Setup check and feature status |
| `POST /api/auth/register`, `login`, `logout` · `GET /api/auth/me` | Sign-in |
| `POST /api/auth/reset/check`, `reset` | Use a password reset link |
| `GET, POST /api/projects` · `GET, PATCH, DELETE /api/projects/:id` | Projects |
| `PATCH /api/account/profile` · `POST /api/account/password`, `sign-out-all` | Settings |
| `DELETE /api/account` | Delete account |
| `GET /api/credits`, `/rates`, `/history`, `/usage` | Balances, prices, history |
| `POST /api/credits/estimate` · `PATCH /api/credits/limit` | Cost estimate, daily limit |
| `GET /api/payments` · `POST /api/payments/orders` · `GET /api/payments/orders/:id` | Top-up |
| `POST /api/payments/orders/:id/claim` | "I have transferred" (adds nothing) |
| `GET /api/admin/payments` · `POST /api/admin/payments/:id/approve`, `reject` | Admin only |
| `GET /api/admin/users` · `POST /api/admin/users/:id/status`, `reset-link`, `credits` | Admin only: accounts |
| `POST /api/webhooks/sepay` | Signed SePay notification (off by default) |
| `GET /api/voices`, `/facets`, `/one` · `PUT /api/voices/favorite` · `POST /api/voices/used` | Voice library |
| `POST /api/voices/preview`, `/speech` · `GET /api/voices/clips`, `/clips/:id` | Listen and generate |
| `GET /api/voices/file/model`, `config`, `sample` | Files of a device voice |
| `GET /api/admin/voices` · `POST /api/admin/voices/sync`, `enable` | Admin only: fill the library |
| `GET, PATCH /api/account/claude-spending` | Let Claude spend Credits (off by default) |
| `POST /mcp` | Remote MCP endpoint (OAuth bearer token) |
| `/.well-known/oauth-*` · `POST /oauth/register`, `/oauth/token` | Sign-in for Claude |
| `GET, POST /api/oauth/authorize` | Approval screen |
| `GET /api/connections` · `DELETE /api/connections/:id` | Connected apps |
| `GET, POST /api/media` · `GET, DELETE /api/media/:id` | Videos and their results |
| `PUT /api/media/:id/parts/:n` · `POST /api/media/:id/complete` | Upload in parts |
| `POST, DELETE /api/media/:id/transcript` · `PUT …/transcript/parts/:n` | Transcript |
| `POST /api/media/:id/frames` · `POST /api/media/storage` | Key frames, extra storage |
| `GET /api/files/:id/:file` | Signed download link (no sign-in) |
| `GET, PATCH /api/admin/storage` | Admin only: storage use and sales |
| `POST /api/admin/storage/test` | Admin only: try the real file store |
| `POST /api/render-requests` | Record render demand (free) |
| `GET /api/admin/vps` and related | Admin only: VPS readiness |

## Credits

- 100 Daily Credits for eligible accounts, back to 100 at 00:00 Vietnam time, spent before
  Purchased Credits. See [pricing](docs/PRICING.md) for limits.
- Change prices or the allowance in the Cloudflare D1 console:

```sql
UPDATE credit_rates SET credits = 40 WHERE operation = 'render_720p';
UPDATE app_settings SET value = 50 WHERE key = 'daily_credits';
```

A new allowance applies from each user's next daily reset. Do not edit wallet balances by
hand: the ledger would no longer add up. Use **Dashboard → Users → Change Credits** instead.
