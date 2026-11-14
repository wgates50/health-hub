import assert from "node:assert/strict";
import { before, test } from "node:test";
import { useMemoryDb } from "./helpers";
import {
  e1rm,
  getExerciseHistory,
  getLiftingSessions,
  getPersonalRecords,
  liftingByDay,
  listExercises,
  parseStrongCsv,
  storeStrongSets,
  strongStatus,
} from "../lib/strong";

const CSV = `Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE
2026-11-10 18:04:31,"Legs A",1h 5m,"Squat (Barbell)",W,60,8,0,0,"","",
2026-11-10 18:04:31,"Legs A",1h 5m,"Squat (Barbell)",1,120,5,0,0,"","",8
2026-11-10 18:04:31,"Legs A",1h 5m,"Squat (Barbell)",2,125,5,0,0,"felt strong","",9
2026-11-10 18:04:31,"Legs A",1h 5m,"Leg Press",1,200,10,0,0,"","",
2026-11-12 07:30:00,"Push",55m,"Bench Press (Barbell)",1,90,6,0,0,"","",
2026-11-12 07:30:00,"Push",55m,"Plank",1,0,0,0,60,"","",
2026-11-12 07:30:00,"Push",55m,"Rest Timer",1,0,0,0,0,"","",
`;

const CSV_SEMICOLON = `Date;Workout Name;Duration;Exercise Name;Set Order;Weight;Weight Unit;Reps;RPE;Distance;Distance Unit;Seconds;Notes;Workout Notes
2026-11-13 18:00:00;Legs B;50m;Romanian Deadlift (Barbell);1;100,5;kg;8;;0;;0;;
2026-11-13 18:00:00;Legs B;50m;Front Squat (Barbell);1;90;kg;3;;0;;0;;
`;

before(async () => {
  await useMemoryDb();
});

test("parses a Strong export and skips rows with no work", () => {
  const { sets, skipped } = parseStrongCsv(CSV);
  assert.equal(sets.length, 6);
  assert.equal(skipped, 1);
  assert.equal(sets[0].workout_start, "2026-11-10 18:04:31");
  assert.equal(sets[0].set_order, "W");
  assert.equal(sets[0].weight_unit, "kg");
  assert.equal(sets[5].seconds, 60);
});

test("handles semicolons and decimal commas", () => {
  const { sets } = parseStrongCsv(CSV_SEMICOLON);
  assert.equal(sets.length, 2);
  assert.equal(sets[0].weight, 100.5);
  assert.equal(sets[0].exercise, "Romanian Deadlift (Barbell)");
});

test("rejects files that aren't Strong exports", () => {
  assert.throws(() => parseStrongCsv("a,b\n1,2\n"), /doesn't look like a Strong export/);
});

test("Epley e1RM", () => {
  assert.equal(e1rm(100, 1), 100);
  assert.equal(e1rm(100, 5), 116.7);
  assert.equal(e1rm(100, 20), null);
  assert.equal(e1rm(0, 5), null);
});

test("stores, groups and summarises sessions", async () => {
  const summary = await storeStrongSets(parseStrongCsv(CSV).sets);
  assert.deepEqual(summary, { sets: 6, sessions: 2, from: "2026-11-10", to: "2026-11-12" });
  const { sessions } = await getLiftingSessions("2026-11-01", "2026-11-30");
  assert.equal(sessions.length, 2);
  const legs = sessions[0];
  assert.equal(legs.workout, "Legs A");
  const squat = legs.exercises.find((e) => e.exercise === "Squat (Barbell)")!;
  assert.equal(squat.working_sets, 2);
  assert.equal(squat.warmup_sets, 1);
  assert.deepEqual(squat.top_set, { weight: 125, reps: 5, rpe: 9 });
  assert.equal(squat.best_e1rm?.e1rm, 145.8);
  assert.equal(squat.volume, 120 * 5 + 125 * 5);
  assert.ok(Array.isArray((squat as any).sets));
});

test("re-uploading the same span replaces rather than duplicates", async () => {
  await storeStrongSets(parseStrongCsv(CSV).sets);
  const status = await strongStatus();
  assert.equal(status.sets, 6);
  assert.equal(status.sessions, 2);
  await storeStrongSets(parseStrongCsv(CSV_SEMICOLON).sets);
  const after = await strongStatus();
  assert.equal(after.sets, 8);
  assert.equal(after.last_session, "2026-11-13");
});

test("exercise history matches loosely", async () => {
  const res: any = await getExerciseHistory("squat");
  assert.deepEqual(new Set(res.matched_exercises), new Set(["Squat (Barbell)", "Front Squat (Barbell)"]));
  const back: any = await getExerciseHistory("squat barbell", "2026-11-10", "2026-11-10");
  const squat = back.history.find((h: any) => h.exercise === "Squat (Barbell)");
  assert.equal(squat.sessions.length, 1);
  assert.equal(squat.sessions[0].top_set.weight, 125);
  const none: any = await getExerciseHistory("curl");
  assert.equal(none.matched_exercises.length, 0);
});

test("personal records skip warm-ups", async () => {
  const { records } = await getPersonalRecords();
  const squat = records.find((r: any) => r.exercise === "Squat (Barbell)")!;
  assert.equal(squat.heaviest.weight, 125);
  assert.equal(squat.best_e1rm?.e1rm, 145.8);
  const filtered = await getPersonalRecords("bench");
  assert.equal(filtered.records.length, 1);
});

test("daily lifting summary and exercise list", async () => {
  const days = await liftingByDay("2026-11-10", "2026-11-13");
  assert.equal(days.length, 3);
  assert.equal(days[0].day, "2026-11-10");
  assert.equal(days[0].working_sets, 3);
  assert.equal(days[0].volume, 120 * 5 + 125 * 5 + 200 * 10);
  const { exercises } = await listExercises();
  assert.equal(exercises.length, 6);
});
