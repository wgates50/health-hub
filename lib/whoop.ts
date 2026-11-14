import {
  WHOOP_API_BASE,
  WHOOP_AUTH_URL,
  WHOOP_SCOPES,
  WHOOP_TOKEN_URL,
  appUrl,
  whoopClientId,
  whoopClientSecret,
  whoopRedirectUri,
} from "./config";
import { decrypt, encrypt, sha256 } from "./crypto";
import { addDays, localDateTime, localDay } from "./dates";
import { getDb, kvGet, kvSet } from "./db";

// ---------- OAuth with WHOOP ----------

export class WhoopNotConnectedError extends Error {
  constructor(detail?: string) {
    super(
      `WHOOP isn't connected${detail ? ` (${detail})` : ""}. Open ${appUrl()}/login and sign in with WHOOP to reconnect.`,
    );
  }
}

export class WhoopApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
};

type StoredTokens = {
  access_enc: string;
  refresh_enc: string | null;
  refresh_fp: string | null;
  expires_at: number;
  scope?: string;
  updated_at: string;
};

function requireClient() {
  const id = whoopClientId();
  const secret = whoopClientSecret();
  if (!id || !secret) {
    throw new Error("WHOOP_CLIENT_ID and WHOOP_CLIENT_SECRET must be set in Vercel's Environment Variables.");
  }
  return { id, secret };
}

export function whoopAuthorizeUrl(state: string): string {
  const { id } = requireClient();
  const url = new URL(WHOOP_AUTH_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", id);
  url.searchParams.set("redirect_uri", whoopRedirectUri());
  url.searchParams.set("scope", WHOOP_SCOPES.join(" "));
  url.searchParams.set("state", state);
  return url.toString();
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(WHOOP_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new WhoopApiError(res.status, `WHOOP token request failed (${res.status}): ${text.slice(0, 300)}`);
  }
  const json = JSON.parse(text) as TokenResponse;
  if (!json.access_token) throw new WhoopApiError(500, "WHOOP returned no access token");
  return json;
}

export async function exchangeWhoopCode(code: string): Promise<TokenResponse> {
  const { id, secret } = requireClient();
  return tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: whoopRedirectUri(),
    client_id: id,
    client_secret: secret,
  });
}

function toStored(t: TokenResponse, previousRefresh?: string | null): StoredTokens {
  const refresh = t.refresh_token ?? previousRefresh ?? null;
  return {
    access_enc: encrypt(t.access_token),
    refresh_enc: refresh ? encrypt(refresh) : null,
    refresh_fp: refresh ? sha256(refresh) : null,
    expires_at: Date.now() + (t.expires_in ?? 3600) * 1000,
    scope: t.scope,
    updated_at: new Date().toISOString(),
  };
}

export async function saveWhoopTokens(t: TokenResponse): Promise<void> {
  await kvSet("whoop_tokens", toStored(t));
}

async function loadTokens(): Promise<StoredTokens | undefined> {
  return kvGet<StoredTokens>("whoop_tokens");
}

export async function whoopConnectionInfo() {
  const t = await loadTokens();
  return t ? { connected: true, has_refresh_token: Boolean(t.refresh_enc), last_refreshed: t.updated_at } : { connected: false };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Refreshes the WHOOP token. WHOOP rotates refresh tokens, so only one refresh may win. */
async function refreshTokens(current: StoredTokens): Promise<string> {
  if (!current.refresh_enc) throw new WhoopNotConnectedError("no refresh token");
  const { id, secret } = requireClient();
  let refresh: string;
  try {
    refresh = decrypt(current.refresh_enc);
  } catch {
    throw new WhoopNotConnectedError("stored token can't be read, the WHOOP secret probably changed");
  }
  try {
    const fresh = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: refresh,
      client_id: id,
      client_secret: secret,
      scope: "offline",
    });
    const stored = toStored(fresh, refresh);
    const db = await getDb();
    const updated = await db.query(
      `update app_kv set v = $2::jsonb, updated_at = now()
       where k = 'whoop_tokens' and v->>'refresh_fp' = $1 returning k`,
      [current.refresh_fp, JSON.stringify(stored)],
    );
    if (updated.length === 0) {
      // Another request refreshed first; its tokens are the valid ones.
      const latest = await loadTokens();
      if (latest) return decrypt(latest.access_enc);
    }
    return fresh.access_token;
  } catch (err) {
    // A parallel request may have rotated the token. Use its result if so.
    await sleep(700);
    const latest = await loadTokens();
    if (latest && latest.refresh_fp !== current.refresh_fp && latest.expires_at > Date.now() + 30_000) {
      return decrypt(latest.access_enc);
    }
    if (err instanceof WhoopApiError && (err.status === 400 || err.status === 401)) {
      throw new WhoopNotConnectedError("WHOOP rejected the saved sign-in");
    }
    throw err;
  }
}

// Parallel API calls in one request share a single refresh.
let refreshInFlight: Promise<string> | null = null;

async function accessToken(forceRefresh = false): Promise<string> {
  const t = await loadTokens();
  if (!t) throw new WhoopNotConnectedError();
  if (!forceRefresh && t.expires_at > Date.now() + 60_000) {
    try {
      return decrypt(t.access_enc);
    } catch {
      throw new WhoopNotConnectedError("stored token can't be read, the WHOOP secret probably changed");
    }
  }
  if (!refreshInFlight) {
    refreshInFlight = refreshTokens(t).finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

/** Used by the daily keep-alive cron so the refresh token never goes stale. */
export async function refreshWhoopNow(): Promise<void> {
  await accessToken(true);
}

export async function whoopGet<T = any>(path: string, params: Record<string, string> = {}): Promise<T> {
  const url = new URL(`${WHOOP_API_BASE}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let token = await accessToken();
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    if (res.status === 401 && attempt === 0) {
      token = await accessToken(true);
      continue;
    }
    if (res.status === 429 && attempt < 2) {
      const wait = Math.min(Number(res.headers.get("retry-after")) || 2, 5);
      await sleep(wait * 1000);
      continue;
    }
    const text = await res.text();
    if (!res.ok) {
      if (res.status === 401) throw new WhoopNotConnectedError("WHOOP rejected the access token");
      throw new WhoopApiError(res.status, `WHOOP API ${path} failed (${res.status}): ${text.slice(0, 300)}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }
  throw new WhoopApiError(429, "WHOOP is rate limiting requests; try again in a minute.");
}

async function collection(path: string, startIso: string, endIso: string, maxPages = 40): Promise<any[]> {
  const records: any[] = [];
  let next: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const params: Record<string, string> = { limit: "25", start: startIso, end: endIso };
    if (next) params.nextToken = next;
    const res = await whoopGet<{ records?: any[]; next_token?: string | null }>(path, params);
    records.push(...(res.records ?? []));
    next = res.next_token || undefined;
    if (!next) break;
  }
  return records;
}

export async function revokeWhoopAccess(): Promise<void> {
  try {
    const token = await accessToken();
    await fetch(`${WHOOP_API_BASE}/v2/user/access`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // Best effort: the local tokens are deleted either way.
  }
}

// ---------- Shaping WHOOP records ----------

const round = (n: unknown, dp = 1): number | null =>
  typeof n === "number" && Number.isFinite(n) ? Math.round(n * 10 ** dp) / 10 ** dp : null;
const hours = (ms: unknown) => (typeof ms === "number" ? round(ms / 3_600_000, 2) : null);
const minutes = (ms: unknown) => (typeof ms === "number" ? round(ms / 60_000, 1) : null);
const kcal = (kj: unknown) => (typeof kj === "number" ? Math.round(kj / 4.184) : null);

export function shapeSleep(s: any) {
  const st = s.score?.stage_summary ?? {};
  const need = s.score?.sleep_needed ?? {};
  const asleepMs =
    (st.total_light_sleep_time_milli ?? 0) + (st.total_slow_wave_sleep_time_milli ?? 0) + (st.total_rem_sleep_time_milli ?? 0);
  const needMs =
    (need.baseline_milli ?? 0) +
    (need.need_from_sleep_debt_milli ?? 0) +
    (need.need_from_recent_strain_milli ?? 0) +
    (need.need_from_recent_nap_milli ?? 0);
  return {
    id: s.id,
    cycle_id: s.cycle_id,
    nap: Boolean(s.nap),
    wake_date: s.end ? localDay(s.end, s.timezone_offset) : null,
    bedtime: s.start ? localDateTime(s.start, s.timezone_offset) : null,
    wake_time: s.end ? localDateTime(s.end, s.timezone_offset) : null,
    score_state: s.score_state,
    in_bed_h: hours(st.total_in_bed_time_milli),
    asleep_h: s.score ? hours(asleepMs) : null,
    light_h: hours(st.total_light_sleep_time_milli),
    deep_h: hours(st.total_slow_wave_sleep_time_milli),
    rem_h: hours(st.total_rem_sleep_time_milli),
    awake_h: hours(st.total_awake_time_milli),
    sleep_need_h: s.score ? hours(needMs) : null,
    performance_pct: round(s.score?.sleep_performance_percentage, 0),
    consistency_pct: round(s.score?.sleep_consistency_percentage, 0),
    efficiency_pct: round(s.score?.sleep_efficiency_percentage, 0),
    respiratory_rate: round(s.score?.respiratory_rate, 1),
    disturbances: st.disturbance_count ?? null,
    sleep_cycles: st.sleep_cycle_count ?? null,
  };
}

export function shapeRecovery(r: any, sleepById: Map<string, any>) {
  const sl = r.sleep_id ? sleepById.get(r.sleep_id) : undefined;
  return {
    cycle_id: r.cycle_id,
    sleep_id: r.sleep_id,
    wake_date: sl?.end ? localDay(sl.end, sl.timezone_offset) : r.created_at ? localDay(r.created_at, sl?.timezone_offset) : null,
    score_state: r.score_state,
    recovery_pct: round(r.score?.recovery_score, 0),
    hrv_ms: round(r.score?.hrv_rmssd_milli, 1),
    resting_hr: round(r.score?.resting_heart_rate, 0),
    spo2_pct: round(r.score?.spo2_percentage, 1),
    skin_temp_c: round(r.score?.skin_temp_celsius, 2),
    calibrating: Boolean(r.score?.user_calibrating),
  };
}

/** A cycle runs bedtime → next bedtime; it is labelled with the day it mostly covers. */
export function cycleDay(c: any): string {
  const start = Date.parse(c.start);
  return localDay(new Date(start + 12 * 3_600_000).toISOString(), c.timezone_offset);
}

export function shapeCycle(c: any) {
  return {
    id: c.id,
    date: cycleDay(c),
    in_progress: !c.end,
    start: c.start ? localDateTime(c.start, c.timezone_offset) : null,
    end: c.end ? localDateTime(c.end, c.timezone_offset) : null,
    score_state: c.score_state,
    day_strain: round(c.score?.strain, 1),
    calories_burned: kcal(c.score?.kilojoule),
    avg_hr: round(c.score?.average_heart_rate, 0),
    max_hr: round(c.score?.max_heart_rate, 0),
    timezone_offset: c.timezone_offset,
  };
}

export function shapeWorkout(w: any) {
  const z = w.score?.zone_durations ?? {};
  const durationMs = w.start && w.end ? Date.parse(w.end) - Date.parse(w.start) : null;
  return {
    id: w.id,
    date: w.start ? localDay(w.start, w.timezone_offset) : null,
    start: w.start ? localDateTime(w.start, w.timezone_offset) : null,
    sport: w.sport_name ?? null,
    duration_min: minutes(durationMs),
    score_state: w.score_state,
    strain: round(w.score?.strain, 1),
    avg_hr: round(w.score?.average_heart_rate, 0),
    max_hr: round(w.score?.max_heart_rate, 0),
    calories: kcal(w.score?.kilojoule),
    distance_km: typeof w.score?.distance_meter === "number" ? round(w.score.distance_meter / 1000, 2) : null,
    hr_coverage_pct: typeof w.score?.percent_recorded === "number" ? round(w.score.percent_recorded * 100, 0) : null,
    zone_minutes: w.score
      ? {
          z0: minutes(z.zone_zero_milli),
          z1: minutes(z.zone_one_milli),
          z2: minutes(z.zone_two_milli),
          z3: minutes(z.zone_three_milli),
          z4: minutes(z.zone_four_milli),
          z5: minutes(z.zone_five_milli),
        }
      : null,
  };
}

// ---------- Data access by local day range ----------

/** API window padded so records whose local day falls in the range are all returned. */
function windowFor(start: string, end: string) {
  return {
    startIso: `${addDays(start, -2)}T00:00:00.000Z`,
    endIso: `${addDays(end, 2)}T00:00:00.000Z`,
  };
}

const inRange = (day: string | null, start: string, end: string) => day !== null && day >= start && day <= end;

export async function getSleeps(start: string, end: string, includeNaps = false) {
  const { startIso, endIso } = windowFor(start, end);
  const raw = await collection("/v2/activity/sleep", startIso, endIso);
  return raw
    .map(shapeSleep)
    .filter((s) => inRange(s.wake_date, start, end) && (includeNaps || !s.nap))
    .sort((a, b) => (a.wake_time ?? "").localeCompare(b.wake_time ?? ""));
}

export async function getRecoveries(start: string, end: string) {
  const { startIso, endIso } = windowFor(start, end);
  const [recs, sleeps] = await Promise.all([
    collection("/v2/recovery", startIso, endIso),
    collection("/v2/activity/sleep", startIso, endIso),
  ]);
  const byId = new Map<string, any>(sleeps.map((s: any) => [s.id, s]));
  return recs
    .map((r) => shapeRecovery(r, byId))
    .filter((r) => inRange(r.wake_date, start, end))
    .sort((a, b) => (a.wake_date ?? "").localeCompare(b.wake_date ?? ""));
}

export async function getCycles(start: string, end: string) {
  const { startIso, endIso } = windowFor(start, end);
  const raw = await collection("/v2/cycle", startIso, endIso);
  return raw
    .map(shapeCycle)
    .filter((c) => inRange(c.date, start, end))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export async function getWorkouts(start: string, end: string) {
  const { startIso, endIso } = windowFor(start, end);
  const raw = await collection("/v2/activity/workout", startIso, endIso);
  return raw
    .map(shapeWorkout)
    .filter((w) => inRange(w.date, start, end))
    .sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
}

export async function getProfile() {
  const [profile, body] = await Promise.all([
    whoopGet("/v2/user/profile/basic"),
    whoopGet("/v2/user/measurement/body").catch(() => null),
  ]);
  return {
    first_name: profile.first_name ?? null,
    last_name: profile.last_name ?? null,
    height_m: body?.height_meter ?? null,
    weight_kg: body?.weight_kilogram ?? null,
    max_heart_rate: body?.max_heart_rate ?? null,
  };
}

/** Latest cycle's UTC offset, so "today" follows wherever the athlete currently is. */
export async function currentOffset(): Promise<string | null> {
  const res = await whoopGet<{ records?: any[] }>("/v2/cycle", { limit: "1" });
  return res.records?.[0]?.timezone_offset ?? null;
}
