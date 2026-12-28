# Health Hub

A private app that connects **WHOOP**, **Strong** and **FitBee** to Claude as one custom connector.

- **WHOOP**: read live from WHOOP's official API (recovery, HRV, sleep, strain, workouts).
- **Strong**: upload the CSV export, or send it from the share sheet with an iPhone shortcut.
- **FitBee**: synced through Apple Health by Health Auto Export, or upload FitBee's CSV/zip export.

Claude signs in through the hub's own OAuth server, which hands sign-in to WHOOP, so only your WHOOP account can connect. Nothing in this repository is secret: keys live in Vercel's environment variables.

## Setup (all in the browser)

1. **Vercel → Add New → Project → Import `health-hub`.** Before deploying, open *Environment Variables* and add `WHOOP_CLIENT_ID` and `WHOOP_CLIENT_SECRET` from your WHOOP developer app. Deploy.
2. **Vercel → the project → Storage → Create Database → Neon** (free plan), and connect it to this project. Then **Deployments → ⋯ → Redeploy** so the app picks up `DATABASE_URL`.
3. **WHOOP Developer Dashboard → your app**: set the Redirect URL to `https://<your-app>.vercel.app/api/auth/whoop/callback` and tick all the read scopes. The home page of the app shows the exact URL.
4. **Open the app** and tap **Sign in with WHOOP**. The first WHOOP account to sign in owns the hub.
5. **Claude → Settings → Connectors → Add custom connector.** Name: Health Hub. URL: `https://<your-app>.vercel.app/api/mcp`. Tap Connect, then Continue with WHOOP.
6. **Settings page of the app** (`/settings`): upload Strong and FitBee exports, and copy the details for the Strong shortcut and Health Auto Export.

## What Claude can ask for

| Tool | What it returns |
| --- | --- |
| `get_today` | Last night's recovery and sleep, strain, today's nutrition, latest lifting session |
| `get_daily_overview` | One row per day across all sources, for trends |
| `get_recovery`, `get_sleep`, `get_strain`, `get_whoop_workouts`, `get_whoop_profile` | WHOOP data by local day |
| `get_lifting_sessions`, `get_exercise_history`, `list_exercises`, `get_personal_records` | Strong sessions, sets, e1RM and PRs |
| `get_nutrition` | Daily calories and macros from FitBee |
| `get_food_entries` | Each food logged in FitBee, with its meal and macros |
| `get_apple_health_metrics` | Weight, steps and other Apple Health metrics |
| `get_data_status` | When each source last updated |

## Optional environment variables

| Name | Purpose |
| --- | --- |
| `OWNER_WHOOP_USER_ID` | Lock the hub to one WHOOP user ID instead of "first sign-in wins" |
| `APP_TIMEZONE` | Fallback time zone for "today" (default `Europe/London`) |
| `WEIGHT_UNIT` | Unit for Strong weights when the CSV has none (default `kg`) |
| `ALLOWED_OAUTH_HOSTS` | Extra AI clients allowed to connect (default: Claude only) |
| `APP_URL` | Override the public URL (defaults to Vercel's production URL) |
| `CRON_SECRET` | Protects the daily WHOOP token keep-alive |

## Development

```
npm install
npm test        # in-memory Postgres (PGlite); no network needed
npm run build
```
