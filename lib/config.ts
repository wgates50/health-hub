// Central configuration. Only WHOOP_CLIENT_ID, WHOOP_CLIENT_SECRET and the
// database URL need to be set by hand; everything else has a sensible default.

export const WHOOP_AUTH_URL = "https://api.prod.whoop.com/oauth/oauth2/auth";
export const WHOOP_TOKEN_URL = "https://api.prod.whoop.com/oauth/oauth2/token";
export const WHOOP_API_BASE = "https://api.prod.whoop.com/developer";
export const WHOOP_SCOPES = [
  "offline",
  "read:recovery",
  "read:cycles",
  "read:workout",
  "read:sleep",
  "read:profile",
  "read:body_measurement",
];

export const MCP_SCOPE = "health:read";

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/** Public origin of the app, e.g. https://health-hub-abc.vercel.app */
export function appUrl(): string {
  if (process.env.APP_URL) return trimSlash(process.env.APP_URL);
  const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (prod) return `https://${trimSlash(prod)}`;
  const vercel = process.env.VERCEL_URL;
  if (vercel) return `https://${trimSlash(vercel)}`;
  return `http://localhost:${process.env.PORT || 3000}`;
}

export function mcpResourceUrl(): string {
  return `${appUrl()}/api/mcp`;
}

export function whoopRedirectUri(): string {
  return `${appUrl()}/api/auth/whoop/callback`;
}

export function whoopClientId(): string | undefined {
  return process.env.WHOOP_CLIENT_ID?.trim() || undefined;
}

export function whoopClientSecret(): string | undefined {
  return process.env.WHOOP_CLIENT_SECRET?.trim() || undefined;
}

export function databaseUrl(): string | undefined {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING ||
    undefined
  );
}

/** Optional: lock the hub to one WHOOP account. Otherwise the first sign-in claims it. */
export function ownerWhoopUserId(): string | undefined {
  return process.env.OWNER_WHOOP_USER_ID?.trim() || undefined;
}

/** Fallback time zone for "today" when WHOOP gives no offset. */
export function defaultTimeZone(): string {
  return process.env.APP_TIMEZONE || "Europe/London";
}

/** Unit Strong exports weights in when the CSV has no unit column. */
export function defaultWeightUnit(): string {
  return (process.env.WEIGHT_UNIT || "kg").toLowerCase();
}

/**
 * Hosts allowed as OAuth redirect targets and as client ID metadata URLs.
 * Defaults to Claude's own domains. Add others (comma separated) in
 * ALLOWED_OAUTH_HOSTS if you later connect another AI client.
 */
export function allowedOAuthHosts(): string[] {
  const extra = (process.env.ALLOWED_OAUTH_HOSTS || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return ["claude.ai", "claude.com", "anthropic.com", ...extra];
}

export function setupStatus() {
  return {
    whoopClientId: Boolean(whoopClientId()),
    whoopClientSecret: Boolean(whoopClientSecret()),
    database: Boolean(databaseUrl()),
  };
}
