// Strong (strength training app) CSV import and queries.
// Strong has no API; its "Export Strong Data" CSV holds every set.

import Papa from "papaparse";
import { defaultWeightUnit } from "./config";
import { getDb, logIngest } from "./db";

export type StrongSet = {
  workout_start: string; // "YYYY-MM-DD HH:MM:SS", local wall clock
  workout_name: string | null;
  duration: string | null;
  exercise: string;
  set_order: string | null;
  weight: number | null;
  weight_unit: string | null;
  reps: number | null;
  distance: number | null;
  distance_unit: string | null;
  seconds: number | null;
  rpe: number | null;
  notes: string | null;
  workout_notes: string | null;
};

const HEADER_MAP: Record<string, keyof StrongSet> = {
  date: "workout_start",
  workoutname: "workout_name",
  duration: "duration",
  workoutduration: "duration",
  exercisename: "exercise",
  exercise: "exercise",
  setorder: "set_order",
  weight: "weight",
  weightunit: "weight_unit",
  reps: "reps",
  distance: "distance",
  distanceunit: "distance_unit",
  seconds: "seconds",
  notes: "notes",
  workoutnotes: "workout_notes",
  rpe: "rpe",
};

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

export function parseNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  let s = String(value).trim();
  if (!s) return null;
  if (/^-?\d+,\d+$/.test(s)) s = s.replace(",", ".");
  s = s.replace(/[^0-9.\-]/g, "");
  if (!s || s === "-" || s === ".") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Accepts "2026-11-13 18:04:31", "2026-11-13T18:04", "13/11/2026 18:04". */
export function parseStrongDate(value: string): string | null {
  const s = value.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4].padStart(2, "0")}:${m[5]}:${m[6] ?? "00"}`;
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]} 00:00:00`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i.exec(s);
  if (m) {
    let [a, b] = [Number(m[1]), Number(m[2])];
    // Day first unless that's impossible (UK default).
    let day = a, month = b;
    if (a <= 12 && b > 12) [day, month] = [b, a];
    let hour = Number(m[4]);
    if (m[7]) hour = (hour % 12) + (m[7].toUpperCase() === "PM" ? 12 : 0);
    return `${m[3]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")} ${String(hour).padStart(2, "0")}:${m[5]}:${m[6] ?? "00"}`;
  }
  return null;
}

export function parseStrongCsv(text: string): { sets: StrongSet[]; skipped: number; columns: string[] } {
  const parsed = Papa.parse<string[]>(text.replace(/^﻿/, ""), { skipEmptyLines: true });
  const rows = parsed.data;
  if (rows.length < 2) throw new Error("That file has no workout rows.");
  const header = rows[0].map((h) => HEADER_MAP[norm(h)]);
  if (!header.includes("workout_start") || !header.includes("exercise")) {
    throw new Error("This doesn't look like a Strong export (no Date / Exercise Name columns).");
  }
  const unitFallback = defaultWeightUnit();
  const sets: StrongSet[] = [];
  let skipped = 0;
  for (const row of rows.slice(1)) {
    const rec: Record<string, string> = {};
    header.forEach((key, i) => {
      if (key) rec[key] = row[i] ?? "";
    });
    const start = rec.workout_start ? parseStrongDate(rec.workout_start) : null;
    const exercise = (rec.exercise ?? "").trim();
    if (!start || !exercise) {
      skipped++;
      continue;
    }
    const set: StrongSet = {
      workout_start: start,
      workout_name: rec.workout_name?.trim() || null,
      duration: rec.duration?.trim() || null,
      exercise,
      set_order: rec.set_order?.trim() || null,
      weight: parseNumber(rec.weight),
      weight_unit: rec.weight_unit?.trim().toLowerCase() || unitFallback,
      reps: parseNumber(rec.reps),
      distance: parseNumber(rec.distance),
      distance_unit: rec.distance_unit?.trim() || null,
      seconds: parseNumber(rec.seconds),
      rpe: parseNumber(rec.rpe),
      notes: rec.notes?.trim() || null,
      workout_notes: rec.workout_notes?.trim() || null,
    };
    const hasWork = (set.reps ?? 0) > 0 || (set.seconds ?? 0) > 0 || (set.distance ?? 0) > 0;
    if (!hasWork) {
      skipped++;
      continue;
    }
    sets.push(set);
  }
  if (sets.length === 0) throw new Error("No completed sets found in that file.");
  return { sets, skipped, columns: rows[0] };
}

/** Replaces stored sets in the date span the file covers (Strong exports full history). */
export async function storeStrongSets(sets: StrongSet[]) {
  const starts = sets.map((s) => s.workout_start).sort();
  const from = starts[0];
  const to = starts[starts.length - 1];
  const db = await getDb();
  const stmts = [
    { text: "delete from strong_sets where workout_start >= $1::timestamp and workout_start <= $2::timestamp", params: [from, to] },
  ];
  const CHUNK = 1500;
  for (let i = 0; i < sets.length; i += CHUNK) {
    stmts.push({
      text: `insert into strong_sets (workout_start, workout_name, duration, exercise, set_order, weight, weight_unit,
               reps, distance, distance_unit, seconds, rpe, notes, workout_notes)
             select workout_start::timestamp, workout_name, duration, exercise, set_order, weight, weight_unit,
               reps, distance, distance_unit, seconds, rpe, notes, workout_notes
             from json_to_recordset($1::json) as x(workout_start text, workout_name text, duration text, exercise text,
               set_order text, weight double precision, weight_unit text, reps double precision, distance double precision,
               distance_unit text, seconds double precision, rpe double precision, notes text, workout_notes text)`,
      params: [JSON.stringify(sets.slice(i, i + CHUNK))],
    });
  }
  await db.batch(stmts);
  const sessions = new Set(starts).size;
  const summary = { sets: sets.length, sessions, from: from.slice(0, 10), to: to.slice(0, 10) };
  await logIngest("strong", summary);
  return summary;
}

// ---------- Queries ----------

const isWarmup = (setOrder: string | null) => Boolean(setOrder && /^w/i.test(setOrder));

export function e1rm(weight: number | null, reps: number | null): number | null {
  if (!weight || !reps || weight <= 0 || reps < 1 || reps > 15) return null;
  return Math.round((reps === 1 ? weight : weight * (1 + reps / 30)) * 10) / 10;
}

const SET_COLUMNS = `to_char(workout_start, 'YYYY-MM-DD HH24:MI') as start, workout_name, duration, exercise, set_order,
  weight, weight_unit, reps, distance, distance_unit, seconds, rpe, notes, workout_notes`;

type SetRow = {
  start: string;
  workout_name: string | null;
  duration: string | null;
  exercise: string;
  set_order: string | null;
  weight: number | null;
  weight_unit: string | null;
  reps: number | null;
  distance: number | null;
  distance_unit: string | null;
  seconds: number | null;
  rpe: number | null;
  notes: string | null;
  workout_notes: string | null;
};

function summarizeExercise(exercise: string, sets: SetRow[], includeSets: boolean) {
  const work = sets.filter((s) => !isWarmup(s.set_order));
  const unit = sets.find((s) => s.weight_unit)?.weight_unit ?? null;
  let top: SetRow | null = null;
  let best: { e1rm: number; weight: number; reps: number } | null = null;
  let volume = 0;
  for (const s of work) {
    if (s.weight && s.reps) volume += s.weight * s.reps;
    if (s.weight && (!top || s.weight > (top.weight ?? 0) || (s.weight === top.weight && (s.reps ?? 0) > (top.reps ?? 0)))) top = s;
    const est = e1rm(s.weight, s.reps);
    if (est && (!best || est > best.e1rm)) best = { e1rm: est, weight: s.weight!, reps: s.reps! };
  }
  return {
    exercise,
    unit,
    working_sets: work.length,
    warmup_sets: sets.length - work.length,
    top_set: top ? { weight: top.weight, reps: top.reps, rpe: top.rpe } : null,
    best_e1rm: best,
    volume: Math.round(volume),
    ...(includeSets
      ? {
          sets: sets.map((s) => ({
            set: s.set_order,
            weight: s.weight,
            reps: s.reps,
            ...(s.rpe ? { rpe: s.rpe } : {}),
            ...(s.seconds ? { seconds: s.seconds } : {}),
            ...(s.distance ? { distance: s.distance, distance_unit: s.distance_unit } : {}),
            ...(s.notes ? { notes: s.notes } : {}),
          })),
        }
      : {}),
  };
}

function groupSessions(rows: SetRow[], includeSets: boolean) {
  const sessions = new Map<string, SetRow[]>();
  for (const r of rows) {
    const key = `${r.start}|${r.workout_name ?? ""}`;
    if (!sessions.has(key)) sessions.set(key, []);
    sessions.get(key)!.push(r);
  }
  return [...sessions.values()].map((sets) => {
    const byExercise = new Map<string, SetRow[]>();
    for (const s of sets) {
      if (!byExercise.has(s.exercise)) byExercise.set(s.exercise, []);
      byExercise.get(s.exercise)!.push(s);
    }
    const exercises = [...byExercise.entries()].map(([ex, exSets]) => summarizeExercise(ex, exSets, includeSets));
    return {
      date: sets[0].start.slice(0, 10),
      start: sets[0].start,
      workout: sets[0].workout_name,
      duration: sets[0].duration,
      notes: sets[0].workout_notes,
      total_volume: exercises.reduce((sum, e) => sum + e.volume, 0),
      working_sets: exercises.reduce((sum, e) => sum + e.working_sets, 0),
      exercises,
    };
  });
}

export async function getLiftingSessions(start: string, end: string, includeSets = true) {
  const db = await getDb();
  const rows = await db.query<SetRow>(
    `select ${SET_COLUMNS} from strong_sets
     where workout_start >= $1::date and workout_start < ($2::date + 1)
     order by workout_start, id`,
    [start, end],
  );
  const sessions = groupSessions(rows, includeSets);
  // Keep very long ranges readable.
  if (includeSets && sessions.length > 40) return { note: "Many sessions, so set-by-set detail is left out.", sessions: groupSessions(rows, false) };
  return { sessions };
}

async function matchExercises(term: string): Promise<string[]> {
  const db = await getDb();
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const conditions = words.map((_, i) => `lower(exercise) like $${i + 1}`).join(" and ");
  const rows = await db.query<{ exercise: string }>(
    `select exercise from strong_sets where ${conditions} group by exercise order by count(*) desc limit 12`,
    words.map((w) => `%${w}%`),
  );
  return rows.map((r) => r.exercise);
}

export async function getExerciseHistory(term: string, start?: string, end?: string) {
  const matched = await matchExercises(term);
  if (matched.length === 0) return { matched_exercises: [], note: "No exercise in your Strong data matches that name. Try list_exercises." };
  const db = await getDb();
  const rows = await db.query<SetRow>(
    `select ${SET_COLUMNS} from strong_sets
     where exercise = any($1::text[])
       and ($2::date is null or workout_start >= $2::date)
       and ($3::date is null or workout_start < ($3::date + 1))
     order by workout_start, id`,
    [matched, start ?? null, end ?? null],
  );
  const byExercise = new Map<string, SetRow[]>();
  for (const r of rows) {
    if (!byExercise.has(r.exercise)) byExercise.set(r.exercise, []);
    byExercise.get(r.exercise)!.push(r);
  }
  return {
    matched_exercises: matched,
    history: [...byExercise.entries()].map(([exercise, exRows]) => {
      const bySession = new Map<string, SetRow[]>();
      for (const r of exRows) {
        if (!bySession.has(r.start)) bySession.set(r.start, []);
        bySession.get(r.start)!.push(r);
      }
      return {
        exercise,
        sessions: [...bySession.entries()].map(([startTime, sets]) => {
          const s = summarizeExercise(exercise, sets, false);
          return { date: startTime.slice(0, 10), workout: sets[0].workout_name, top_set: s.top_set, best_e1rm: s.best_e1rm, working_sets: s.working_sets, volume: s.volume };
        }),
      };
    }),
  };
}

export async function listExercises() {
  const db = await getDb();
  const rows = await db.query<any>(
    `select exercise, count(distinct workout_start)::int as sessions,
            to_char(min(workout_start), 'YYYY-MM-DD') as first_done,
            to_char(max(workout_start), 'YYYY-MM-DD') as last_done
     from strong_sets group by exercise order by max(workout_start) desc`,
  );
  return { exercises: rows };
}

export async function getPersonalRecords(term?: string) {
  const db = await getDb();
  const filter = term ? await matchExercises(term) : null;
  if (filter && filter.length === 0) return { records: [], note: "No exercise matches that name." };
  const base = `select exercise, to_char(workout_start, 'YYYY-MM-DD') as date, weight, reps, weight_unit,
      case when reps = 1 then weight when reps between 2 and 15 then weight * (1 + reps / 30.0) end as e1rm
    from strong_sets
    where weight > 0 and reps >= 1 and coalesce(set_order, '') !~* '^w'
      and ($1::text[] is null or exercise = any($1::text[]))`;
  const [heaviest, bestE1rm] = await Promise.all([
    db.query<any>(`select distinct on (lower(exercise)) * from (${base}) s order by lower(exercise), weight desc, reps desc, date asc`, [filter]),
    db.query<any>(`select distinct on (lower(exercise)) * from (${base}) s where e1rm is not null order by lower(exercise), e1rm desc, date asc`, [filter]),
  ]);
  const best = new Map(bestE1rm.map((r: any) => [r.exercise.toLowerCase(), r]));
  return {
    records: heaviest.map((h: any) => {
      const b: any = best.get(h.exercise.toLowerCase());
      return {
        exercise: h.exercise,
        unit: h.weight_unit,
        heaviest: { weight: h.weight, reps: h.reps, date: h.date },
        best_e1rm: b ? { e1rm: Math.round(b.e1rm * 10) / 10, weight: b.weight, reps: b.reps, date: b.date } : null,
      };
    }),
  };
}

export async function liftingByDay(start: string, end: string) {
  const db = await getDb();
  return db.query<any>(
    `select to_char(workout_start, 'YYYY-MM-DD') as day,
            count(distinct workout_start)::int as sessions,
            count(*) filter (where coalesce(set_order, '') !~* '^w')::int as working_sets,
            round(sum(case when weight > 0 and reps > 0 and coalesce(set_order, '') !~* '^w' then weight * reps else 0 end))::int as volume,
            string_agg(distinct workout_name, ', ') as workouts
     from strong_sets where workout_start >= $1::date and workout_start < ($2::date + 1)
     group by 1 order by 1`,
    [start, end],
  );
}

export async function strongStatus() {
  const db = await getDb();
  const [stats] = await db.query<any>(
    `select count(*)::int as sets, count(distinct workout_start)::int as sessions,
            to_char(min(workout_start), 'YYYY-MM-DD') as first_session,
            to_char(max(workout_start), 'YYYY-MM-DD') as last_session
     from strong_sets`,
  );
  const [last] = await db.query<any>(
    "select received_at, summary from ingest_log where source = 'strong' order by id desc limit 1",
  );
  return { ...stats, last_upload: last?.received_at ?? null };
}
