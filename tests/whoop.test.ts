import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { useMemoryDb } from "./helpers";
import { kvGet } from "../lib/db";
import { localDay, resolveRange } from "../lib/dates";
import {
  cycleDay,
  getCycles,
  getRecoveries,
  getSleeps,
  saveWhoopTokens,
  shapeSleep,
  shapeWorkout,
  whoopConnectionInfo,
} from "../lib/whoop";

const realFetch = globalThis.fetch;

const SLEEP_LONDON = {
  id: "s1",
  cycle_id: 10,
  nap: false,
  start: "2026-11-13T23:10:00.000Z",
  end: "2026-11-14T07:05:00.000Z",
  timezone_offset: "+00:00",
  score_state: "SCORED",
  score: {
    stage_summary: {
      total_in_bed_time_milli: 28_500_000,
      total_awake_time_milli: 1_800_000,
      total_light_sleep_time_milli: 12_600_000,
      total_slow_wave_sleep_time_milli: 6_300_000,
      total_rem_sleep_time_milli: 7_200_000,
      sleep_cycle_count: 5,
      disturbance_count: 9,
    },
    sleep_needed: { baseline_milli: 27_000_000, need_from_sleep_debt_milli: 1_800_000, need_from_recent_strain_milli: 600_000, need_from_recent_nap_milli: 0 },
    respiratory_rate: 15.2,
    sleep_performance_percentage: 88,
    sleep_consistency_percentage: 80,
    sleep_efficiency_percentage: 93.6,
  },
};

const SLEEP_LA = { ...SLEEP_LONDON, id: "s2", cycle_id: 11, start: "2026-11-15T07:00:00.000Z", end: "2026-11-15T14:30:00.000Z", timezone_offset: "-08:00" };

before(async () => {
  await useMemoryDb();
});

after(() => {
  globalThis.fetch = realFetch;
});

test("local days follow the record's own offset", () => {
  assert.equal(localDay("2026-11-14T07:05:00.000Z", "+00:00"), "2026-11-14");
  assert.equal(localDay("2026-11-15T03:30:00.000Z", "-08:00"), "2026-11-14");
  assert.equal(cycleDay({ start: "2026-11-13T23:10:00.000Z", timezone_offset: "+00:00" }), "2026-11-14");
  assert.equal(cycleDay({ start: "2026-11-14T00:40:00.000Z", timezone_offset: "+00:00" }), "2026-11-14");
});

test("sleep shaping", () => {
  const s = shapeSleep(SLEEP_LONDON);
  assert.equal(s.wake_date, "2026-11-14");
  assert.equal(s.asleep_h, 7.25);
  assert.equal(s.deep_h, 1.75);
  assert.equal(s.sleep_need_h, 8.17);
  assert.equal(s.bedtime, "2026-11-13 23:10");
  assert.equal(shapeSleep(SLEEP_LA).wake_date, "2026-11-15");
  assert.equal(shapeSleep(SLEEP_LA).wake_time, "2026-11-15 06:30");
});

test("workout shaping converts units", () => {
  const w = shapeWorkout({
    id: "w1",
    start: "2026-11-14T17:00:00.000Z",
    end: "2026-11-14T18:05:00.000Z",
    timezone_offset: "+00:00",
    sport_name: "weightlifting",
    score_state: "SCORED",
    score: { strain: 11.234, average_heart_rate: 118, max_heart_rate: 171, kilojoule: 1673.6, percent_recorded: 0.99, zone_durations: { zone_two_milli: 1_200_000 } },
  });
  assert.equal(w.duration_min, 65);
  assert.equal(w.calories, 400);
  assert.equal(w.strain, 11.2);
  assert.equal(w.hr_coverage_pct, 99);
  assert.equal(w.zone_minutes?.z2, 20);
});

test("ranges", () => {
  assert.deepEqual(resolveRange(undefined, undefined, "2026-11-14"), { start: "2026-11-08", end: "2026-11-14" });
  assert.deepEqual(resolveRange("2026-11-01", undefined, "2026-11-14"), { start: "2026-11-01", end: "2026-11-07" });
  assert.throws(() => resolveRange("2026-11-10", "2026-11-01", "2026-11-14"), /on or before/);
  assert.throws(() => resolveRange("2024-01-01", "2026-11-14", "2026-11-14"), /at most/);
  assert.throws(() => resolveRange("2026-13-01", undefined, "2026-11-14"), /YYYY-MM-DD/);
});

test("refreshes an expired token, paginates and joins recovery to sleep", async () => {
  const calls: string[] = [];
  let refreshCount = 0;
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    calls.push(`${init?.method ?? "GET"} ${url.pathname}${url.searchParams.get("nextToken") ? "?next" : ""}`);
    if (url.pathname === "/oauth/oauth2/token") {
      const body = new URLSearchParams(String(init?.body));
      assert.equal(body.get("grant_type"), "refresh_token");
      assert.equal(body.get("refresh_token"), "refresh-1");
      refreshCount++;
      return Response.json({ access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
    }
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer access-2");
    if (url.pathname === "/developer/v2/recovery") {
      if (!url.searchParams.get("nextToken")) {
        return Response.json({ records: [{ cycle_id: 10, sleep_id: "s1", score_state: "SCORED", score: { recovery_score: 67, hrv_rmssd_milli: 58.44, resting_heart_rate: 52 } }], next_token: "p2" });
      }
      return Response.json({ records: [{ cycle_id: 11, sleep_id: "s2", score_state: "SCORED", score: { recovery_score: 34, hrv_rmssd_milli: 40.1, resting_heart_rate: 58 } }], next_token: null });
    }
    if (url.pathname === "/developer/v2/activity/sleep") return Response.json({ records: [SLEEP_LONDON, SLEEP_LA] });
    if (url.pathname === "/developer/v2/cycle") {
      return Response.json({ records: [{ id: 10, start: "2026-11-13T23:10:00.000Z", end: "2026-11-14T23:30:00.000Z", timezone_offset: "+00:00", score_state: "SCORED", score: { strain: 12.3, kilojoule: 10460, average_heart_rate: 70, max_heart_rate: 160 } }] });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  await saveWhoopTokens({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 0 });
  const recs = await getRecoveries("2026-11-14", "2026-11-15");
  assert.equal(refreshCount, 1);
  assert.deepEqual(
    recs.map((r) => [r.wake_date, r.recovery_pct, r.hrv_ms]),
    [
      ["2026-11-14", 67, 58.4],
      ["2026-11-15", 34, 40.1],
    ],
  );
  assert.ok(calls.includes("GET /developer/v2/recovery?next"), "followed next_token");

  const stored: any = await kvGet("whoop_tokens");
  assert.ok(!JSON.stringify(stored).includes("refresh-2"), "tokens are encrypted at rest");
  assert.ok((await whoopConnectionInfo()).connected);

  const sleeps = await getSleeps("2026-11-15", "2026-11-15");
  assert.equal(sleeps.length, 1);
  assert.equal(sleeps[0].id, "s2");
  const cycles = await getCycles("2026-11-14", "2026-11-14");
  assert.equal(cycles[0].day_strain, 12.3);
  assert.equal(cycles[0].calories_burned, 2500);
  assert.equal(refreshCount, 1, "fresh token is reused");
});
