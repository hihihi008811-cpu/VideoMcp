# VideoMCP

An AI video studio that Claude will control through Remote MCP.

**Status: phase 1 of 9.** Accounts and projects work. Credits, payments, the Claude
connection, voices, video analysis, editing and rendering are not built yet.

- [Deploy from an Android phone](docs/DEPLOY.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Project manifest](PROJECT_MANIFEST.md)

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Build and run locally with a local D1 database |
| `npm test` | API, database-rule and password-key tests |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Build the website into `dist/` |
| `npm run deploy` | Apply migrations and deploy (needs `D1_DATABASE_ID`) |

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
| `GET, POST /api/projects` · `GET, PATCH, DELETE /api/projects/:id` | Projects |
| `PATCH /api/account/profile` · `POST /api/account/password`, `sign-out-all` | Settings |
| `DELETE /api/account` | Delete account |
