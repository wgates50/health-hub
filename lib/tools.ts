import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defaultTimeZone } from "./config";
import { addDays, resolveRange, todayAtOffset, todayInZone } from "./dates";
import { DbNotConfiguredError } from "./db";
import { getFoodEntries, getHealthMetrics, getNutrition, listHealthMetrics, nutritionStatus } from "./nutrition";
import {
  getExerciseHistory,
  getLiftingSessions,
  getPersonalRecords,
  liftingByDay,
  listExercises,
  strongStatus,
} from "./strong";
import {
  WhoopNotConnectedError,
  currentOffset,
  getCycles,
  getProfile,
  getRecoveries,
  getSleeps,
  getWorkouts,
  whoopConnectionInfo,
} from "./whoop";

export const SERVER_INSTRUCTIONS = `Will's private Health Hub: WHOOP (recovery, HRV, sleep, strain, workouts, read live from WHOOP's API), Strong (strength sessions, every set) and FitBee nutrition (calories and macros, via Apple Health or CSV upload), plus other Apple Health metrics such as weight and steps.
Dates are the athlete's local calendar days (YYYY-MM-DD). Recovery and sleep are filed under the day the athlete woke up (wake_date). A WHOOP strain day runs bedtime to bedtime and is labelled with the day it mostly covers. Strong weights are in the unit given (usually kg). e1RM uses the Epley formula on non-warm-up sets of 15 reps or fewer.
Start with get_today for "how am I doing today" questions and get_daily_overview for trends or comparisons across sources. If data looks stale, get_data_status shows when each source last updated.`;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const rangeShape = {
  start_date: day.optional().describe("First local day, YYYY-MM-DD. Defaults to 6 days before end_date."),
  end_date: day.optional().describe("Last local day, YYYY-MM-DD. Defaults to today."),
};

const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}

function fail(err: unknown) {
  const message =
    err instanceof WhoopNotConnectedError || err instanceof DbNotConfiguredError
      ? err.message
      : `Something went wrong: ${(err as Error)?.message ?? String(err)}`;
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

const today = () => todayInZone(defaultTimeZone());

async function safely<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (err) {
    return { error: (err as Error).message };
  }
}

export function registerTools(server: McpServer) {
  server.registerTool(
    "get_today",
    {
      title: "Today at a glance",
      description:
        "Snapshot for today: last night's WHOOP recovery (score, HRV, resting HR) and sleep, today's and yesterday's strain, today's WHOOP workouts, today's and yesterday's nutrition, and the most recent Strong session. Each part reports its own error if a source isn't connected.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    async () => {
      try {
        const offset = await currentOffset().catch(() => null);
        const t = offset ? todayAtOffset(offset) : today();
        const y = addDays(t, -1);
        const [recovery, sleep, cycles, workouts, nutrition, lifting] = await Promise.all([
          safely(async () => (await getRecoveries(y, t)).at(-1) ?? null),
          safely(async () => (await getSleeps(y, t)).at(-1) ?? null),
          safely(() => getCycles(y, t)),
          safely(() => getWorkouts(t, t)),
          safely(() => getNutrition(y, t)),
          safely(async () => {
            const { sessions } = await getLiftingSessions(addDays(t, -13), t, true);
            return sessions.at(-1) ?? null;
          }),
        ]);
        return ok({ today: t, utc_offset: offset, recovery, last_sleep: sleep, strain: cycles, whoop_workouts_today: workouts, nutrition, latest_lifting_session: lifting });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_daily_overview",
    {
      title: "Daily overview across sources",
      description:
        "One row per day joining WHOOP (recovery %, HRV, resting HR, hours asleep, sleep performance, day strain, calories burned), FitBee nutrition (calories, protein, carbs, fat) and Strong lifting (sessions, working sets, volume). Best for trends and spotting relationships, for example protein versus recovery or training volume versus HRV. Up to 120 days.",
      inputSchema: z.object(rangeShape),
      annotations: readOnly,
    },
    async ({ start_date, end_date }) => {
      try {
        const { start, end } = resolveRange(start_date, end_date, today(), 14, 120);
        const [recoveries, sleeps, cycles, nutrition, lifting, weight] = await Promise.all([
          safely(() => getRecoveries(start, end)),
          safely(() => getSleeps(start, end)),
          safely(() => getCycles(start, end)),
          safely(() => getNutrition(start, end)),
          safely(() => liftingByDay(start, end)),
          safely(() => getHealthMetrics(start, end, ["weight_body_mass", "body_mass", "weight"])),
        ]);
        const rows: Record<string, any> = {};
        const row = (d: string) => (rows[d] ??= { date: d });
        if (Array.isArray(recoveries))
          for (const r of recoveries) if (r.wake_date) Object.assign(row(r.wake_date), { recovery_pct: r.recovery_pct, hrv_ms: r.hrv_ms, resting_hr: r.resting_hr });
        if (Array.isArray(sleeps))
          for (const s of sleeps) if (s.wake_date) Object.assign(row(s.wake_date), { asleep_h: s.asleep_h, sleep_performance_pct: s.performance_pct });
        if (Array.isArray(cycles)) for (const c of cycles) Object.assign(row(c.date), { day_strain: c.day_strain, calories_burned: c.calories_burned });
        if (nutrition && "days" in nutrition)
          for (const n of nutrition.days) Object.assign(row(n.day), { calories_eaten: n.calories, protein_g: n.protein_g, carbs_g: n.carbs_g, fat_g: n.fat_g });
        if (Array.isArray(lifting))
          for (const l of lifting) Object.assign(row(l.day), { lifting_sessions: l.sessions, working_sets: l.working_sets, lifting_volume: l.volume, workouts: l.workouts });
        if (weight && !("error" in weight)) {
          for (const series of Object.values(weight)) for (const d of series.days) row(d.day).weight = Math.round(d.value * 10) / 10;
        }
        const errors = Object.fromEntries(
          Object.entries({ recoveries, sleeps, cycles, nutrition, lifting })
            .filter(([, v]) => v && typeof v === "object" && "error" in (v as any))
            .map(([k, v]) => [k, (v as any).error]),
        );
        return ok({
          start,
          end,
          days: Object.values(rows).sort((a, b) => a.date.localeCompare(b.date)),
          ...(Object.keys(errors).length ? { source_errors: errors } : {}),
        });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_recovery",
    {
      title: "WHOOP recovery",
      description:
        "WHOOP recovery per morning: recovery score (0-100%), HRV (rMSSD, ms), resting heart rate, SpO2, skin temperature. Filed under wake_date. Up to 366 days.",
      inputSchema: z.object(rangeShape),
      annotations: readOnly,
    },
    async ({ start_date, end_date }) => {
      try {
        const { start, end } = resolveRange(start_date, end_date, today());
        return ok({ start, end, recoveries: await getRecoveries(start, end) });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_sleep",
    {
      title: "WHOOP sleep",
      description:
        "WHOOP sleep per night: bedtime, wake time, hours in bed and asleep, light / deep (slow wave) / REM / awake hours, sleep need, performance, consistency and efficiency %, respiratory rate, disturbances. Filed under wake_date. Naps are left out unless include_naps is true. Up to 366 days.",
      inputSchema: z.object({ ...rangeShape, include_naps: z.boolean().optional() }),
      annotations: readOnly,
    },
    async ({ start_date, end_date, include_naps }) => {
      try {
        const { start, end } = resolveRange(start_date, end_date, today());
        return ok({ start, end, sleeps: await getSleeps(start, end, Boolean(include_naps)) });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_strain",
    {
      title: "WHOOP day strain",
      description:
        "WHOOP physiological days (cycles): day strain (0-21, logarithmic), calories burned, average and max heart rate. The current day is marked in_progress and keeps rising until bedtime. Up to 366 days.",
      inputSchema: z.object(rangeShape),
      annotations: readOnly,
    },
    async ({ start_date, end_date }) => {
      try {
        const { start, end } = resolveRange(start_date, end_date, today());
        return ok({ start, end, days: await getCycles(start, end) });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_whoop_workouts",
    {
      title: "WHOOP workouts",
      description:
        "Workouts WHOOP tracked: sport, start time, duration, strain, average / max heart rate, calories, distance and minutes in heart-rate zones 0-5. For sets and reps use the Strong tools instead. Up to 366 days.",
      inputSchema: z.object(rangeShape),
      annotations: readOnly,
    },
    async ({ start_date, end_date }) => {
      try {
        const { start, end } = resolveRange(start_date, end_date, today());
        return ok({ start, end, workouts: await getWorkouts(start, end) });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_whoop_profile",
    {
      title: "WHOOP profile",
      description: "First name plus height, weight and max heart rate as stored on the WHOOP profile (weight is self-entered, not a weigh-in).",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    async () => {
      try {
        return ok(await getProfile());
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_lifting_sessions",
    {
      title: "Strong sessions",
      description:
        "Strong workouts in a date range. Each session lists its exercises with working and warm-up set counts, top set, best estimated 1RM, volume (weight × reps) and, unless include_sets is false, every set. Up to 366 days; long ranges drop the set detail.",
      inputSchema: z.object({ ...rangeShape, include_sets: z.boolean().optional().describe("Defaults to true") }),
      annotations: readOnly,
    },
    async ({ start_date, end_date, include_sets }) => {
      try {
        const { start, end } = resolveRange(start_date, end_date, today());
        return ok({ start, end, ...(await getLiftingSessions(start, end, include_sets !== false)) });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_exercise_history",
    {
      title: "Exercise progress",
      description:
        "Session-by-session history for one exercise from Strong: top set, best estimated 1RM, working sets and volume. Name matching is loose ('squat' matches 'Squat (Barbell)' and 'Front Squat'); matched_exercises lists what matched. Dates are optional.",
      inputSchema: z.object({
        exercise: z.string().min(2).describe("Exercise name or part of it"),
        start_date: day.optional(),
        end_date: day.optional(),
      }),
      annotations: readOnly,
    },
    async ({ exercise, start_date, end_date }) => {
      try {
        return ok(await getExerciseHistory(exercise, start_date, end_date));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "list_exercises",
    {
      title: "Exercises in Strong",
      description: "Every exercise in the Strong data with how many sessions included it and when it was first and last done.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    async () => {
      try {
        return ok(await listExercises());
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_personal_records",
    {
      title: "Personal records",
      description: "Heaviest working set and best estimated 1RM (with date) per exercise from Strong. Optionally filter by exercise name.",
      inputSchema: z.object({ exercise: z.string().optional() }),
      annotations: readOnly,
    },
    async ({ exercise }) => {
      try {
        return ok(await getPersonalRecords(exercise));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_nutrition",
    {
      title: "FitBee nutrition",
      description:
        "Daily calories, protein, carbs, fat, fibre, sugar, sodium and water from FitBee (through Apple Health or a CSV upload), with averages over days that have calories logged. Today's figures only cover what has been logged and synced so far. Up to 366 days.",
      inputSchema: z.object(rangeShape),
      annotations: readOnly,
    },
    async ({ start_date, end_date }) => {
      try {
        const { start, end } = resolveRange(start_date, end_date, today());
        return ok({ start, end, ...(await getNutrition(start, end)) });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_food_entries",
    {
      title: "FitBee foods",
      description:
        "Every food logged in FitBee, one row each: day, meal, food name, calories, protein, carbs and fat. Use it to see which foods repeat and which push the macros off target; use get_nutrition for daily totals. Up to 92 days.",
      inputSchema: z.object(rangeShape),
      annotations: readOnly,
    },
    async ({ start_date, end_date }) => {
      try {
        const { start, end } = resolveRange(start_date, end_date, today(), 7, 92);
        return ok({ start, end, ...(await getFoodEntries(start, end)) });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_apple_health_metrics",
    {
      title: "Other Apple Health metrics",
      description:
        "Daily values for other Apple Health metrics pushed by Health Auto Export, such as weight_body_mass, step_count or active_energy. Leave metrics empty to list what's available; otherwise pass metric names. Up to 366 days.",
      inputSchema: z.object({ ...rangeShape, metrics: z.array(z.string()).optional() }),
      annotations: readOnly,
    },
    async ({ start_date, end_date, metrics }) => {
      try {
        if (!metrics || metrics.length === 0) return ok({ available: await listHealthMetrics() });
        const { start, end } = resolveRange(start_date, end_date, today(), 30);
        return ok({ start, end, metrics: await getHealthMetrics(start, end, metrics) });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_data_status",
    {
      title: "Data sources status",
      description:
        "Whether WHOOP is connected and when Strong, FitBee and Apple Health data last arrived, with the date span each covers. Use it when data seems missing or stale.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    async () => {
      try {
        const [whoop, strong, nutrition, health] = await Promise.all([
          safely(() => whoopConnectionInfo()),
          safely(() => strongStatus()),
          safely(() => nutritionStatus()),
          safely(() => listHealthMetrics()),
        ]);
        return ok({ whoop, strong, nutrition, apple_health_metrics: health });
      } catch (err) {
        return fail(err);
      }
    },
  );
}
