// Owner, web sessions and the upload key.

import { ownerWhoopUserId } from "./config";
import { decrypt, encrypt, randomToken, safeEqual, sha256 } from "./crypto";
import { getDb, kvGet, kvSet } from "./db";

export const SESSION_COOKIE = "hh_session";
const SESSION_DAYS = 30;

export type Owner = { user_id: string; first_name: string | null; claimed_at: string };

export class NotOwnerError extends Error {
  constructor() {
    super("This Health Hub belongs to a different WHOOP account.");
  }
}

export async function getOwner(): Promise<Owner | undefined> {
  return kvGet<Owner>("owner");
}

/** First WHOOP sign-in claims the hub; later sign-ins must be the same account. */
export async function claimOrVerifyOwner(profile: { user_id: number | string; first_name?: string | null }): Promise<Owner> {
  const userId = String(profile.user_id);
  const pinned = ownerWhoopUserId();
  if (pinned && pinned !== userId) throw new NotOwnerError();
  const existing = await getOwner();
  if (existing) {
    if (existing.user_id !== userId) throw new NotOwnerError();
    return existing;
  }
  const owner: Owner = { user_id: userId, first_name: profile.first_name ?? null, claimed_at: new Date().toISOString() };
  const db = await getDb();
  // Insert only if nobody claimed it in the meantime.
  const rows = await db.query(
    `insert into app_kv (k, v) values ('owner', $1::jsonb) on conflict (k) do nothing returning k`,
    [JSON.stringify(owner)],
  );
  if (rows.length === 0) {
    const now = await getOwner();
    if (!now || now.user_id !== userId) throw new NotOwnerError();
    return now;
  }
  return owner;
}

// ---------- Web sessions (settings page) ----------

export async function createSession(): Promise<{ value: string; maxAge: number }> {
  const value = randomToken(32);
  const db = await getDb();
  await db.batch([
    { text: "delete from web_sessions where expires_at < now()" },
    {
      text: `insert into web_sessions (session_hash, expires_at) values ($1, now() + interval '${SESSION_DAYS} days')`,
      params: [sha256(value)],
    },
  ]);
  return { value, maxAge: SESSION_DAYS * 86400 };
}

export async function sessionValid(value: string | undefined | null): Promise<boolean> {
  if (!value) return false;
  const db = await getDb();
  const rows = await db.query("select 1 from web_sessions where session_hash = $1 and expires_at > now()", [sha256(value)]);
  return rows.length > 0;
}

export async function destroySession(value: string | undefined | null): Promise<void> {
  if (!value) return;
  const db = await getDb();
  await db.query("delete from web_sessions where session_hash = $1", [sha256(value)]);
}

export function cookieFromRequest(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

export function sessionCookieHeader(value: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearSessionCookieHeader(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

// ---------- Upload key (Strong shortcut, Health Auto Export) ----------

type StoredKey = { enc: string; hash: string; created_at: string };

export async function getIngestKey(): Promise<string> {
  const stored = await kvGet<StoredKey>("ingest_key");
  if (stored) {
    try {
      return decrypt(stored.enc);
    } catch {
      // Secret changed; fall through and make a new key.
    }
  }
  return rotateIngestKey();
}

export async function rotateIngestKey(): Promise<string> {
  const key = `hhk_${randomToken(24)}`;
  await kvSet("ingest_key", { enc: encrypt(key), hash: sha256(key), created_at: new Date().toISOString() });
  return key;
}

async function ingestKeyMatches(candidate: string): Promise<boolean> {
  const stored = await kvGet<StoredKey>("ingest_key");
  return Boolean(stored && candidate && safeEqual(sha256(candidate), stored.hash));
}

/** Upload endpoints accept the upload key (header or ?key=) or a signed-in browser session. */
export async function ingestAuthorized(req: Request): Promise<boolean> {
  const auth = req.headers.get("authorization");
  const candidates = [
    auth?.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : undefined,
    req.headers.get("x-api-key") ?? undefined,
    new URL(req.url).searchParams.get("key") ?? undefined,
  ].filter((c): c is string => Boolean(c));
  for (const c of candidates) if (await ingestKeyMatches(c)) return true;
  return sessionValid(cookieFromRequest(req, SESSION_COOKIE));
}
