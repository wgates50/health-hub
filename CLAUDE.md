# Health Hub: notes for Claude

Will's private MCP server on Vercel (Next.js App Router, Neon Postgres). Will doesn't use the command line: give setup and deployment steps as browser actions (Vercel dashboard, WHOOP developer dashboard, GitHub web, Claude settings).

## Layout
- `app/api/mcp/route.ts`: MCP endpoint (`mcp-handler` 2.x, MCP SDK v2), wrapped in `withMcpAuth`.
- `lib/oauth.ts`: OAuth 2.1 server for MCP clients (DCR and Client ID Metadata Documents, PKCE S256, rotating refresh tokens). Redirects are limited to Claude's hosts plus loopback (`ALLOWED_OAUTH_HOSTS` extends this).
- `app/oauth/*`, `app/.well-known/*`: OAuth endpoints and metadata.
- `app/api/auth/whoop/callback`: WHOOP sign-in for both MCP authorization and the settings page. Verifies the WHOOP account is the owner before storing tokens.
- `lib/whoop.ts`: WHOOP v2 client. Tokens are AES-GCM encrypted with a key derived from `WHOOP_CLIENT_SECRET`. WHOOP rotates refresh tokens, so refreshes are de-duplicated and compare-and-swapped.
- `lib/strong.ts`: Strong CSV import (full-history export, replaced by date span) and lifting queries.
- `lib/nutrition.ts`: FitBee CSV/zip import and Health Auto Export JSON ingest.
- `lib/tools.ts`: MCP tool definitions. Days are local `YYYY-MM-DD`; recovery and sleep use the wake date.
- `lib/db.ts`: schema is created lazily on first use (no migrations step).

## Checks
- `npm test` runs everything against PGlite (in-memory Postgres) with a faked WHOOP API.
- `npm run build` must pass before pushing; Vercel deploys `main` automatically.
