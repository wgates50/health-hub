// A small OAuth 2.1 authorization server so Claude can connect to the hub.
// Sign-in is delegated to WHOOP: only the WHOOP account that owns the hub
// can authorize a client. Supports Dynamic Client Registration and Client ID
// Metadata Documents (client_id is an https URL).

import { MCP_SCOPE, allowedOAuthHosts, appUrl, mcpResourceUrl } from "./config";
import { pkceMatches, randomToken, safeEqual, sha256 } from "./crypto";
import { getDb } from "./db";

export const ACCESS_TOKEN_TTL_S = 8 * 3600;
export const REFRESH_TOKEN_TTL_S = 180 * 24 * 3600;
const CODE_TTL_S = 600;
const AUTH_REQUEST_TTL_MIN = 20;

export class OAuthError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export type Client = {
  client_id: string;
  client_name: string | null;
  redirect_uris: string[];
  client_secret_hash: string | null;
  kind: "dcr" | "cimd";
};

function hostAllowed(host: string): boolean {
  const h = host.toLowerCase();
  return allowedOAuthHosts().some((allowed) => h === allowed || h.endsWith(`.${allowed}`));
}

/** Claude's callback hosts, plus loopback for local testing tools. */
export function redirectUriAllowed(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]")) {
    return true;
  }
  return u.protocol === "https:" && hostAllowed(u.hostname);
}

export function authServerMetadata() {
  const base = appUrl();
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [MCP_SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

// ---------- Clients ----------

export async function registerClient(body: any) {
  const redirectUris: unknown = body?.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.some((u) => typeof u !== "string")) {
    throw new OAuthError("invalid_redirect_uri", "redirect_uris must be a non-empty array of URLs");
  }
  const bad = (redirectUris as string[]).find((u) => !redirectUriAllowed(u));
  if (bad) throw new OAuthError("invalid_redirect_uri", `Redirect URI not allowed: ${bad}`);

  const method: string = body?.token_endpoint_auth_method || "none";
  if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) {
    throw new OAuthError("invalid_client_metadata", `Unsupported token_endpoint_auth_method: ${method}`);
  }
  const clientId = `hh_${randomToken(18)}`;
  const secret = method === "none" ? null : randomToken(32);
  const name = typeof body?.client_name === "string" ? body.client_name.slice(0, 120) : null;

  const db = await getDb();
  await db.query(
    `insert into oauth_clients (client_id, client_secret_hash, client_name, redirect_uris, kind)
     values ($1, $2, $3, $4::jsonb, 'dcr')`,
    [clientId, secret ? sha256(secret) : null, name, JSON.stringify(redirectUris)],
  );
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_name: name ?? undefined,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: method,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    scope: MCP_SCOPE,
  };
}

async function fetchClientMetadata(clientId: string): Promise<Client> {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    throw new OAuthError("invalid_client", "Unknown client");
  }
  if (url.protocol !== "https:" || !hostAllowed(url.hostname)) {
    throw new OAuthError("invalid_client", `Clients from ${url.hostname} aren't allowed to connect to this hub`);
  }
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(5000), redirect: "error" });
  if (!res.ok) throw new OAuthError("invalid_client", `Couldn't read the client's metadata (${res.status})`);
  const text = await res.text();
  if (text.length > 64_000) throw new OAuthError("invalid_client", "Client metadata is too large");
  let doc: any;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new OAuthError("invalid_client", "Client metadata isn't valid JSON");
  }
  if (doc.client_id !== clientId) throw new OAuthError("invalid_client", "Client metadata doesn't match its URL");
  const uris: string[] = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u: unknown) => typeof u === "string") : [];
  const client: Client = {
    client_id: clientId,
    client_name: typeof doc.client_name === "string" ? doc.client_name.slice(0, 120) : url.hostname,
    redirect_uris: uris,
    client_secret_hash: null,
    kind: "cimd",
  };
  const db = await getDb();
  await db.query(
    `insert into oauth_clients (client_id, client_secret_hash, client_name, redirect_uris, kind)
     values ($1, null, $2, $3::jsonb, 'cimd')
     on conflict (client_id) do update set client_name = excluded.client_name, redirect_uris = excluded.redirect_uris`,
    [clientId, client.client_name, JSON.stringify(uris)],
  );
  return client;
}

export async function getClient(clientId: string, { refreshMetadata = false } = {}): Promise<Client> {
  if (!clientId) throw new OAuthError("invalid_client", "client_id is required");
  if (clientId.startsWith("https://")) {
    if (refreshMetadata) return fetchClientMetadata(clientId);
  }
  const db = await getDb();
  const rows = await db.query<any>(
    "select client_id, client_name, redirect_uris, client_secret_hash, kind from oauth_clients where client_id = $1",
    [clientId],
  );
  if (rows[0]) return rows[0] as Client;
  if (clientId.startsWith("https://")) return fetchClientMetadata(clientId);
  throw new OAuthError("invalid_client", "Unknown client. Remove the connector in Claude and add it again.", 401);
}

/** Authenticates the client at the token endpoint. Public clients send no secret. */
export async function authenticateClient(req: Request, form: URLSearchParams): Promise<Client> {
  let clientId = form.get("client_id") ?? "";
  let secret = form.get("client_secret");
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("basic ")) {
    const decoded = Buffer.from(auth.slice(6).trim(), "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i > 0) {
      clientId = decodeURIComponent(decoded.slice(0, i));
      secret = decodeURIComponent(decoded.slice(i + 1));
    }
  }
  const client = await getClient(clientId);
  if (client.client_secret_hash) {
    if (!secret || !safeEqual(sha256(secret), client.client_secret_hash)) {
      throw new OAuthError("invalid_client", "Client authentication failed", 401);
    }
  }
  return client;
}

// ---------- Authorization requests ----------

export type PendingRequest = {
  id: string;
  kind: "mcp" | "web";
  client_id: string | null;
  redirect_uri: string | null;
  client_state: string | null;
  code_challenge: string | null;
  scope: string | null;
  resource: string | null;
};

function normalizeResource(resource: string | null): string {
  if (!resource) return mcpResourceUrl();
  const r = resource.replace(/\/+$/, "");
  const allowed = [mcpResourceUrl(), appUrl()];
  if (!allowed.includes(r)) throw new OAuthError("invalid_target", `Unknown resource: ${resource}`);
  return mcpResourceUrl();
}

/** Validates an /oauth/authorize request. Throws OAuthError with `redirectable` info. */
export async function validateAuthorizeRequest(params: URLSearchParams) {
  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  const client = await getClient(clientId, { refreshMetadata: clientId.startsWith("https://") });
  if (!redirectUri || !client.redirect_uris.includes(redirectUri)) {
    throw new OAuthError("invalid_request", "The redirect URI doesn't match this client's registration");
  }
  if (!redirectUriAllowed(redirectUri)) throw new OAuthError("invalid_request", "Redirect URI not allowed");

  // From here on, errors can be sent back to the client.
  const state = params.get("state");
  const fail = (code: string, description: string) => ({ ok: false as const, client, redirectUri, state, code, description });
  if (params.get("response_type") !== "code") return fail("unsupported_response_type", "response_type must be code");
  const challenge = params.get("code_challenge");
  if (!challenge || params.get("code_challenge_method") !== "S256") {
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required");
  }
  let resource: string;
  try {
    resource = normalizeResource(params.get("resource"));
  } catch (e) {
    return fail("invalid_target", (e as Error).message);
  }
  return { ok: true as const, client, redirectUri, state, challenge, resource, scope: MCP_SCOPE };
}

export async function createPendingRequest(p: Omit<PendingRequest, "id">): Promise<string> {
  const id = randomToken(24); // also used as WHOOP's state (must be 8+ chars)
  const db = await getDb();
  await db.query(
    `delete from auth_requests where created_at < now() - interval '${AUTH_REQUEST_TTL_MIN} minutes'`,
  );
  await db.query(
    `insert into auth_requests (id, kind, client_id, redirect_uri, client_state, code_challenge, scope, resource)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, p.kind, p.client_id, p.redirect_uri, p.client_state, p.code_challenge, p.scope, p.resource],
  );
  return id;
}

/** One-time read of a pending request (by WHOOP's returned state). */
export async function consumePendingRequest(id: string): Promise<PendingRequest | null> {
  const db = await getDb();
  const rows = await db.query<PendingRequest>(
    `delete from auth_requests where id = $1 and created_at > now() - interval '${AUTH_REQUEST_TTL_MIN} minutes'
     returning id, kind, client_id, redirect_uri, client_state, code_challenge, scope, resource`,
    [id],
  );
  return rows[0] ?? null;
}

export async function peekPendingRequest(id: string): Promise<PendingRequest | null> {
  const db = await getDb();
  const rows = await db.query<PendingRequest>(
    `select id, kind, client_id, redirect_uri, client_state, code_challenge, scope, resource from auth_requests
     where id = $1 and created_at > now() - interval '${AUTH_REQUEST_TTL_MIN} minutes'`,
    [id],
  );
  return rows[0] ?? null;
}

// ---------- Codes and tokens ----------

export async function issueAuthCode(p: PendingRequest): Promise<string> {
  const code = randomToken(32);
  const db = await getDb();
  await db.query(
    `insert into auth_codes (code_hash, client_id, redirect_uri, code_challenge, scope, resource, expires_at)
     values ($1, $2, $3, $4, $5, $6, now() + interval '${CODE_TTL_S} seconds')`,
    [sha256(code), p.client_id, p.redirect_uri, p.code_challenge, p.scope, p.resource],
  );
  return code;
}

async function issueTokens(clientId: string, scope: string, resource: string) {
  const access = randomToken(32);
  const refresh = randomToken(32);
  const db = await getDb();
  await db.batch([
    {
      text: `insert into auth_tokens (token_hash, kind, client_id, scope, resource, expires_at)
             values ($1, 'access', $2, $3, $4, now() + interval '${ACCESS_TOKEN_TTL_S} seconds')`,
      params: [sha256(access), clientId, scope, resource],
    },
    {
      text: `insert into auth_tokens (token_hash, kind, client_id, scope, resource, expires_at)
             values ($1, 'refresh', $2, $3, $4, now() + interval '${REFRESH_TOKEN_TTL_S} seconds')`,
      params: [sha256(refresh), clientId, scope, resource],
    },
    { text: `delete from auth_tokens where expires_at < now() - interval '7 days'` },
  ]);
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_S,
    refresh_token: refresh,
    scope,
  };
}

export async function exchangeCode(client: Client, form: URLSearchParams) {
  const code = form.get("code") ?? "";
  const verifier = form.get("code_verifier") ?? "";
  const redirectUri = form.get("redirect_uri") ?? "";
  if (!code || !verifier) throw new OAuthError("invalid_request", "code and code_verifier are required");
  const db = await getDb();
  const rows = await db.query<any>(
    `update auth_codes set used_at = now()
     where code_hash = $1 and used_at is null and expires_at > now()
     returning client_id, redirect_uri, code_challenge, scope, resource`,
    [sha256(code)],
  );
  const row = rows[0];
  if (!row) throw new OAuthError("invalid_grant", "The authorization code is invalid or has expired");
  if (row.client_id !== client.client_id) throw new OAuthError("invalid_grant", "Code was issued to another client");
  if (redirectUri && redirectUri !== row.redirect_uri) throw new OAuthError("invalid_grant", "redirect_uri mismatch");
  if (!pkceMatches(verifier, row.code_challenge)) throw new OAuthError("invalid_grant", "PKCE verification failed");
  if (form.get("resource")) normalizeResource(form.get("resource"));
  return issueTokens(client.client_id, row.scope || MCP_SCOPE, row.resource || mcpResourceUrl());
}

export async function refreshAccess(client: Client, form: URLSearchParams) {
  const refresh = form.get("refresh_token") ?? "";
  if (!refresh) throw new OAuthError("invalid_request", "refresh_token is required");
  const db = await getDb();
  const rows = await db.query<any>(
    `update auth_tokens set revoked_at = now()
     where token_hash = $1 and kind = 'refresh' and revoked_at is null and expires_at > now()
     returning client_id, scope, resource`,
    [sha256(refresh)],
  );
  const row = rows[0];
  if (!row) throw new OAuthError("invalid_grant", "The refresh token is invalid or has expired");
  if (row.client_id !== client.client_id) throw new OAuthError("invalid_grant", "Token was issued to another client");
  return issueTokens(client.client_id, row.scope || MCP_SCOPE, row.resource || mcpResourceUrl());
}

export async function revokeToken(token: string): Promise<void> {
  const db = await getDb();
  await db.query("update auth_tokens set revoked_at = now() where token_hash = $1 and revoked_at is null", [sha256(token)]);
}

export async function revokeAllTokens(): Promise<void> {
  const db = await getDb();
  await db.query("update auth_tokens set revoked_at = now() where revoked_at is null");
}

/** Bearer-token check for the MCP endpoint. */
export async function verifyAccessToken(token: string | undefined) {
  if (!token) return undefined;
  const db = await getDb();
  const rows = await db.query<any>(
    `select client_id, scope, resource, extract(epoch from expires_at)::bigint as exp
     from auth_tokens where token_hash = $1 and kind = 'access' and revoked_at is null and expires_at > now()`,
    [sha256(token)],
  );
  const row = rows[0];
  if (!row) return undefined;
  return {
    token,
    clientId: row.client_id as string,
    scopes: String(row.scope || MCP_SCOPE).split(" "),
    expiresAt: Number(row.exp),
    resource: new URL(row.resource || mcpResourceUrl()),
  };
}
