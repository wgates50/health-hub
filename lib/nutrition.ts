// Nutrition (FitBee) and other Apple Health data.
// Two ways in: FitBee's CSV export (manual upload), or Health Auto Export
// pushing Apple Health data (which FitBee writes to) on a schedule.

import { unzipSync, strFromU8 } from "fflate";
import Papa from "papaparse";
import { getDb, logIngest } from "./db";
import { parseNumber } from "./strong";

export type NutritionDay = {
  day: string;
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  sugar_g: number | null;
  sodium_mg: number | null;
  water_ml: number | null;
};

export type FoodEntry = {
  day: string;
  meal: string | null;
  food: string;
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
};

type NutrientKey = Exclude<keyof NutritionDay, "day">;
const NUTRIENTS: NutrientKey[] = ["calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sugar_g", "sodium_mg", "water_ml"];

const emptyDay = (day: string): NutritionDay => ({
  day,
  calories: null,
  protein_g: null,
  carbs_g: null,
  fat_g: null,
  fiber_g: null,
  sugar_g: null,
  sodium_mg: null,
  water_ml: null,
});

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, "0");

/** Parses a calendar day from common export formats. Ambiguous a/b/yyyy is read day-first. */
export function parseDay(value: string): string | null {
  const s = value.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})/.exec(s);
  if (m) {
    let day = +m[1];
    let month = +m[2];
    if (month > 12 && day <= 12) [day, month] = [month, day];
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return `${m[3]}-${pad(month)}-${pad(day)}`;
  }
  m = /^(?:[a-z]+,?\s+)?([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/i.exec(s);
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[1].toLowerCase()])}-${pad(+m[2])}`;
  m = /^(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})/i.exec(s);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[2].toLowerCase()])}-${pad(+m[1])}`;
  return null;
}

const COLUMN_RULES: { key: NutrientKey; include: RegExp; exclude?: RegExp }[] = [
  { key: "calories", include: /calor|energy|kcal|\bkj\b/, exclude: /goal|target|burn|active|remaining|resting|basal|exercise|%|percent/ },
  { key: "protein_g", include: /protein/, exclude: /goal|target|%|percent/ },
  { key: "carbs_g", include: /carb/, exclude: /goal|target|net|%|percent/ },
  { key: "fat_g", include: /(^|[^a-z])fat([^a-z]|$)/, exclude: /saturated|trans|mono|poly|unsat|goal|target|%|percent|body/ },
  { key: "fiber_g", include: /fib(er|re)/, exclude: /goal|target/ },
  { key: "sugar_g", include: /sugar/, exclude: /goal|target|alcohol/ },
  { key: "sodium_mg", include: /sodium/, exclude: /goal|target/ },
  { key: "water_ml", include: /water/, exclude: /goal|target/ },
];

function unitFactor(key: NutrientKey, header: string): number {
  if (key === "calories" && /\bkj\b|kilojoule/.test(header)) return 1 / 4.184;
  if (key === "sodium_mg" && /\(g\)|\bg\b/.test(header) && !/mg/.test(header)) return 1000;
  if (key === "water_ml") {
    if (/fl\.? ?oz|fluid/.test(header)) return 29.5735;
    if (/\(l\)|\blitre|\bliter/.test(header)) return 1000;
    if (/\bcup/.test(header)) return 236.6;
  }
  return 1;
}

export type CsvNutrition = { days: NutritionDay[]; entries: FoodEntry[]; mapping: Record<string, string>; dateColumn: string; rows: number };

/** Reads a FitBee (or similar) CSV: one row per day or per food, summed by day. */
export function parseNutritionCsv(text: string): CsvNutrition {
  const parsed = Papa.parse<string[]>(text.replace(/^﻿/, ""), { skipEmptyLines: true });
  const rows = parsed.data;
  if (rows.length < 2) throw new Error("That file has no rows.");
  const headers = rows[0].map((h) => String(h).trim());
  const lower = headers.map((h) => h.toLowerCase());

  let dateIdx = lower.findIndex((h) => /^(date|day)$/.test(h));
  if (dateIdx < 0) dateIdx = lower.findIndex((h) => /date|day|logged/.test(h) && !/goal/.test(h));
  if (dateIdx < 0) dateIdx = headers.findIndex((_, i) => rows.slice(1, 6).every((r) => r[i] && parseDay(r[i])));
  if (dateIdx < 0) throw new Error("Couldn't find a date column in that file.");

  const mapping: Record<string, string> = {};
  const columns: { idx: number; key: NutrientKey; factor: number }[] = [];
  for (const rule of COLUMN_RULES) {
    const idx = lower.findIndex(
      (h, i) => i !== dateIdx && rule.include.test(h) && !(rule.exclude?.test(h)) && !columns.some((c) => c.idx === i),
    );
    if (idx >= 0) {
      columns.push({ idx, key: rule.key, factor: unitFactor(rule.key, lower[idx]) });
      mapping[rule.key] = headers[idx];
    }
  }
  if (!columns.some((c) => c.key === "calories" || c.key === "protein_g")) {
    throw new Error("Couldn't find calorie or protein columns in that file.");
  }

  // One row per food: keep the name and meal as well as the daily sum.
  const foodIdx = lower.findIndex((h) => /^(food|item|food[ _]?name|item[ _]?name|name|description)$/.test(h));
  const mealIdx = lower.findIndex((h) => /^meal([ _]?(name|type))?$/.test(h));
  const entries: FoodEntry[] = [];

  const byDay = new Map<string, NutritionDay>();
  let used = 0;
  for (const row of rows.slice(1)) {
    const day = row[dateIdx] ? parseDay(String(row[dateIdx])) : null;
    if (!day) continue;
    const entry = byDay.get(day) ?? emptyDay(day);
    const own = emptyDay(day);
    let any = false;
    for (const c of columns) {
      const n = parseNumber(row[c.idx]);
      if (n === null) continue;
      entry[c.key] = (entry[c.key] ?? 0) + n * c.factor;
      own[c.key] = n * c.factor;
      any = true;
    }
    if (any) {
      byDay.set(day, entry);
      used++;
      const food = foodIdx >= 0 ? String(row[foodIdx] ?? "").trim() : "";
      if (food) {
        const { calories, protein_g, carbs_g, fat_g } = roundDay(own);
        const meal = mealIdx >= 0 ? String(row[mealIdx] ?? "").trim() || null : null;
        entries.push({ day, meal, food, calories, protein_g, carbs_g, fat_g });
      }
    }
  }
  const days = [...byDay.values()].map(roundDay).sort((a, b) => a.day.localeCompare(b.day));
  if (days.length === 0) throw new Error("No dated nutrition rows found in that file.");
  return { days, entries, mapping, dateColumn: headers[dateIdx], rows: used };
}

function roundDay(d: NutritionDay): NutritionDay {
  const out = { ...d };
  for (const k of NUTRIENTS) if (out[k] !== null) out[k] = Math.round(out[k]! * 10) / 10;
  return out;
}

/** Accepts a CSV or a zip of CSVs (FitBee exports either). Picks the daily summary file when there is one. */
export function parseNutritionUpload(bytes: Uint8Array, filename: string): CsvNutrition & { file: string } {
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) return { ...parseNutritionCsv(new TextDecoder().decode(bytes)), file: filename };
  const files = unzipSync(bytes);
  const candidates: (CsvNutrition & { file: string })[] = [];
  const errors: string[] = [];
  for (const [name, data] of Object.entries(files)) {
    if (!/\.csv$/i.test(name) || name.startsWith("__MACOSX")) continue;
    try {
      candidates.push({ ...parseNutritionCsv(strFromU8(data)), file: name });
    } catch (e) {
      errors.push(`${name}: ${(e as Error).message}`);
    }
  }
  if (candidates.length === 0) throw new Error(`No nutrition CSV found in the zip. ${errors.join(" ")}`.trim());
  candidates.sort((a, b) => {
    const score = (c: CsvNutrition & { file: string }) =>
      (/summary|daily|day/i.test(c.file) ? 1000 : 0) + Object.keys(c.mapping).length * 10 + Math.min(c.days.length, 9);
    return score(b) - score(a);
  });
  // The totals can come from a daily summary while the food names sit in another file.
  const best = candidates[0];
  return best.entries.length > 0 ? best : { ...best, entries: candidates.find((c) => c.entries.length > 0)?.entries ?? [] };
}

export async function storeNutritionDays(days: NutritionDay[], source: string) {
  if (days.length === 0) return { days: 0 };
  const db = await getDb();
  await db.query(
    `insert into nutrition_daily (day, source, calories, protein_g, carbs_g, fat_g, fiber_g, sugar_g, sodium_mg, water_ml, updated_at)
     select day::date, $2, calories, protein_g, carbs_g, fat_g, fiber_g, sugar_g, sodium_mg, water_ml, now()
     from json_to_recordset($1::json) as x(day text, calories double precision, protein_g double precision,
       carbs_g double precision, fat_g double precision, fiber_g double precision, sugar_g double precision,
       sodium_mg double precision, water_ml double precision)
     on conflict (day, source) do update set
       calories = coalesce(excluded.calories, nutrition_daily.calories),
       protein_g = coalesce(excluded.protein_g, nutrition_daily.protein_g),
       carbs_g = coalesce(excluded.carbs_g, nutrition_daily.carbs_g),
       fat_g = coalesce(excluded.fat_g, nutrition_daily.fat_g),
       fiber_g = coalesce(excluded.fiber_g, nutrition_daily.fiber_g),
       sugar_g = coalesce(excluded.sugar_g, nutrition_daily.sugar_g),
       sodium_mg = coalesce(excluded.sodium_mg, nutrition_daily.sodium_mg),
       water_ml = coalesce(excluded.water_ml, nutrition_daily.water_ml),
       updated_at = now()`,
    [JSON.stringify(days), source],
  );
  return { days: days.length, from: days[0].day, to: days[days.length - 1].day };
}

/** Replaces the foods of every day in the upload, so sending the same export twice never doubles them. */
export async function storeFoodEntries(entries: FoodEntry[]) {
  if (entries.length === 0) return { entries: 0 };
  const db = await getDb();
  const days = [...new Set(entries.map((e) => e.day))];
  const stmts: { text: string; params?: unknown[] }[] = [
    { text: "delete from nutrition_entries where day in (select value::date from json_array_elements_text($1::json))", params: [JSON.stringify(days)] },
  ];
  const CHUNK = 1500;
  for (let i = 0; i < entries.length; i += CHUNK) {
    stmts.push({
      text: `insert into nutrition_entries (day, meal, food, calories, protein_g, carbs_g, fat_g)
             select day::date, meal, food, calories, protein_g, carbs_g, fat_g
             from json_to_recordset($1::json) as x(day text, meal text, food text, calories double precision,
               protein_g double precision, carbs_g double precision, fat_g double precision)`,
      params: [JSON.stringify(entries.slice(i, i + CHUNK))],
    });
  }
  await db.batch(stmts);
  return { entries: entries.length };
}

// ---------- Health Auto Export (Apple Health) ----------

const NUTRITION_METRICS: { key: NutrientKey; re: RegExp }[] = [
  { key: "calories", re: /^(dietary_energy|dietary_energy_consumed|energy_consumed|dietary_calories)$/ },
  { key: "protein_g", re: /^(dietary_)?protein$/ },
  { key: "carbs_g", re: /^(dietary_)?carbohydrates?$/ },
  { key: "fat_g", re: /^(dietary_fat_total|total_fat|dietary_fat|fat_total)$/ },
  { key: "fiber_g", re: /^(dietary_)?fib(er|re)$/ },
  { key: "sugar_g", re: /^(dietary_)?sugar$/ },
  { key: "sodium_mg", re: /^(dietary_)?sodium$/ },
  { key: "water_ml", re: /^(dietary_)?water$/ },
];

const ADDITIVE = /energy|protein|carbohydrate|fat|fib|sugar|sodium|water|step|distance|flights|exercise_time|stand_time|caffeine|potassium|calcium|iron|cholesterol|vitamin/;

function convert(key: NutrientKey | null, qty: number, units: string): number {
  const u = units.toLowerCase();
  if (key === "calories" && u === "kj") return qty / 4.184;
  if (key === "sodium_mg" && u === "g") return qty * 1000;
  if (key === "water_ml") {
    if (u === "l") return qty * 1000;
    if (u.startsWith("fl_oz") || u === "oz") return qty * 29.5735;
  }
  return qty;
}

export type MetricDay = { metric: string; day: string; qty: number; units: string };

/** Turns a Health Auto Export JSON payload into daily metric values. */
export function parseHealthAutoExport(payload: any): { metrics: MetricDay[]; nutrition: NutritionDay[]; names: string[] } {
  const list: any[] = payload?.data?.metrics ?? payload?.metrics ?? [];
  if (!Array.isArray(list)) throw new Error("Expected Health Auto Export JSON with data.metrics.");
  const metrics: MetricDay[] = [];
  const nutritionByDay = new Map<string, NutritionDay>();
  const names: string[] = [];
  for (const m of list) {
    const name = String(m?.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    if (!name || !Array.isArray(m?.data)) continue;
    names.push(name);
    const units = String(m.units ?? "");
    const nutrient = NUTRITION_METRICS.find((n) => n.re.test(name))?.key ?? null;
    const additive = ADDITIVE.test(name);
    const perDay = new Map<string, { sum: number; count: number }>();
    for (const point of m.data) {
      const raw = typeof point?.qty === "number" ? point.qty : typeof point?.Avg === "number" ? point.Avg : null;
      const day = typeof point?.date === "string" ? parseDay(point.date) : null;
      if (raw === null || !day) continue;
      const v = perDay.get(day) ?? { sum: 0, count: 0 };
      v.sum += raw;
      v.count += 1;
      perDay.set(day, v);
    }
    for (const [day, v] of perDay) {
      const qty = additive ? v.sum : v.sum / v.count;
      metrics.push({ metric: name, day, qty: Math.round(qty * 1000) / 1000, units });
      if (nutrient) {
        const entry = nutritionByDay.get(day) ?? emptyDay(day);
        entry[nutrient] = convert(nutrient, qty, units);
        nutritionByDay.set(day, entry);
      }
    }
  }
  const nutrition = [...nutritionByDay.values()].map(roundDay).sort((a, b) => a.day.localeCompare(b.day));
  return { metrics, nutrition, names };
}

export async function storeHealthMetrics(metrics: MetricDay[]) {
  if (metrics.length === 0) return;
  const db = await getDb();
  await db.query(
    `insert into health_metrics (metric, day, source, qty, units, updated_at)
     select metric, day::date, '', qty, units, now()
     from json_to_recordset($1::json) as x(metric text, day text, qty double precision, units text)
     on conflict (metric, day, source) do update set qty = excluded.qty, units = excluded.units, updated_at = now()`,
    [JSON.stringify(metrics)],
  );
}

export async function ingestHealthAutoExport(payload: any) {
  const { metrics, nutrition, names } = parseHealthAutoExport(payload);
  await storeHealthMetrics(metrics);
  const stored = await storeNutritionDays(nutrition, "apple_health");
  const summary = { metric_names: [...new Set(names)], metric_days: metrics.length, nutrition_days: stored.days };
  await logIngest("health_auto_export", summary);
  return summary;
}

// ---------- Queries ----------

export async function getNutrition(start: string, end: string) {
  const db = await getDb();
  const rows = await db.query<any>(
    `select distinct on (day) day::text as day, source, calories, protein_g, carbs_g, fat_g, fiber_g, sugar_g, sodium_mg, water_ml
     from nutrition_daily where day between $1::date and $2::date
     order by day, updated_at desc`,
    [start, end],
  );
  const logged = rows.filter((r) => r.calories !== null);
  const avg = (k: string) =>
    logged.length ? Math.round(logged.reduce((s, r) => s + (r[k] ?? 0), 0) / logged.length) : null;
  return {
    days: rows,
    days_logged: logged.length,
    averages: logged.length
      ? { calories: avg("calories"), protein_g: avg("protein_g"), carbs_g: avg("carbs_g"), fat_g: avg("fat_g") }
      : null,
  };
}

export async function getFoodEntries(start: string, end: string) {
  const db = await getDb();
  const entries = await db.query<FoodEntry>(
    `select day::text as day, meal, food, calories, protein_g, carbs_g, fat_g
     from nutrition_entries where day between $1::date and $2::date order by day, id`,
    [start, end],
  );
  return { entries, days_with_entries: new Set(entries.map((e) => e.day)).size };
}

export async function getHealthMetrics(start: string, end: string, names?: string[]) {
  const db = await getDb();
  const rows = await db.query<any>(
    `select metric, day::text as day, qty, units from health_metrics
     where day between $1::date and $2::date and ($3::text[] is null or metric = any($3::text[]))
     order by metric, day`,
    [start, end, names && names.length ? names : null],
  );
  const out: Record<string, { units: string; days: { day: string; value: number }[] }> = {};
  for (const r of rows) {
    out[r.metric] ??= { units: r.units, days: [] };
    out[r.metric].days.push({ day: r.day, value: r.qty });
  }
  return out;
}

export async function listHealthMetrics() {
  const db = await getDb();
  return db.query<any>(
    `select metric, min(units) as units, count(*)::int as days, max(day)::text as latest_day
     from health_metrics group by metric order by metric`,
  );
}

export async function nutritionStatus() {
  const db = await getDb();
  const [stats] = await db.query<any>(
    `select count(distinct day)::int as days, min(day)::text as first_day, max(day)::text as last_day from nutrition_daily`,
  );
  const lastBySource = await db.query<any>(
    `select distinct on (source) source, received_at, summary from ingest_log
     where source in ('fitbee_csv', 'health_auto_export') order by source, id desc`,
  );
  return { ...stats, last_imports: lastBySource };
}
