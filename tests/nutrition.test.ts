import assert from "node:assert/strict";
import { before, test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { useMemoryDb } from "./helpers";
import {
  getFoodEntries,
  getHealthMetrics,
  getNutrition,
  ingestHealthAutoExport,
  listHealthMetrics,
  nutritionStatus,
  parseDay,
  parseHealthAutoExport,
  parseNutritionCsv,
  parseNutritionUpload,
  storeFoodEntries,
  storeNutritionDays,
} from "../lib/nutrition";

const DAILY = `Date,Calories,Protein (g),Carbohydrates (g),Fat (g),Saturated Fat (g),Fiber (g),Sugar (g),Sodium (mg),Water (ml),Calorie Goal
2026-11-12,2105,182,190,65,20,30,40,2300,2500,2100
2026-11-13,2050,176,185,60,18,28,35,2100,2000,2100
`;

const FOOD_LOG = `Date,Meal,Food,Calories,Protein,Carbs,Fat
11/13/2026,Breakfast,Oats,350,12,60,6
11/13/2026,Lunch,Chicken,500,50,30,15
14/11/2026,Dinner,Salmon,600,45,10,35
`;

const FITBEE = `date,meal,food_name,calories (kcal),protein (g),carbohydrate (g),total_fat (g)
2026-11-13T00:00:00Z,Breakfast,"Oats, rolled",350.0,12.0,60.0,6.0
2026-11-13T00:00:00Z,Lunch,Chicken,500.0,50.0,30.0,15.0
2026-11-14T00:00:00+0100,Dinner,Salmon,600.0,45.0,10.0,35.0
`;

const HAE = {
  data: {
    metrics: [
      { name: "dietary_energy", units: "kcal", data: [{ date: "2026-11-13 00:00:00 +0000", qty: 2050, source: "FitBee" }] },
      { name: "protein", units: "g", data: [{ date: "2026-11-13 00:00:00 +0000", qty: 176, source: "FitBee" }] },
      { name: "total_fat", units: "g", data: [{ date: "2026-11-13 00:00:00 +0000", qty: 61 }] },
      { name: "weight_body_mass", units: "kg", data: [{ date: "2026-11-13 07:00:00 +0000", qty: 88.2 }] },
      {
        name: "step_count",
        units: "count",
        data: [
          { date: "2026-11-13 00:00:00 +0000", qty: 5000 },
          { date: "2026-11-13 12:00:00 +0000", qty: 3000 },
        ],
      },
      { name: "heart_rate", units: "count/min", data: [{ date: "2026-11-13 00:00:00 +0000", Avg: 60, Min: 50, Max: 120 }] },
    ],
  },
};

before(async () => {
  await useMemoryDb();
});

test("parses common day formats", () => {
  assert.equal(parseDay("2026-11-13"), "2026-11-13");
  assert.equal(parseDay("2026-11-13 08:30:00 +0000"), "2026-11-13");
  assert.equal(parseDay("13/11/2026"), "2026-11-13");
  assert.equal(parseDay("11/13/2026"), "2026-11-13");
  assert.equal(parseDay("Nov 13, 2026"), "2026-11-13");
  assert.equal(parseDay("Friday, November 13, 2026"), "2026-11-13");
  assert.equal(parseDay("13 Nov 2026"), "2026-11-13");
  assert.equal(parseDay("nonsense"), null);
});

test("maps a daily summary CSV and ignores goal and saturated-fat columns", () => {
  const parsed = parseNutritionCsv(DAILY);
  assert.equal(parsed.days.length, 2);
  assert.equal(parsed.mapping.calories, "Calories");
  assert.equal(parsed.mapping.fat_g, "Fat (g)");
  assert.deepEqual(parsed.days[0], {
    day: "2026-11-12",
    calories: 2105,
    protein_g: 182,
    carbs_g: 190,
    fat_g: 65,
    fiber_g: 30,
    sugar_g: 40,
    sodium_mg: 2300,
    water_ml: 2500,
  });
});

test("sums a food log by day", () => {
  const parsed = parseNutritionCsv(FOOD_LOG);
  assert.equal(parsed.days.length, 2);
  assert.equal(parsed.days[0].day, "2026-11-13");
  assert.equal(parsed.days[0].calories, 850);
  assert.equal(parsed.days[0].protein_g, 62);
  assert.equal(parsed.days[1].day, "2026-11-14");
});

test("keeps each food's name and meal from FitBee's export", () => {
  const { entries } = parseNutritionCsv(FITBEE);
  assert.deepEqual(entries[0], { day: "2026-11-13", meal: "Breakfast", food: "Oats, rolled", calories: 350, protein_g: 12, carbs_g: 60, fat_g: 6 });
  assert.equal(entries.length, 3);
  assert.equal(parseNutritionCsv(DAILY).entries.length, 0);
});

test("takes food names from the food log when the totals come from a daily summary", () => {
  const zip = zipSync({ "export/food_entries.csv": strToU8(FITBEE), "export/daily_summary.csv": strToU8(DAILY) });
  const parsed = parseNutritionUpload(zip, "fitbee.zip");
  assert.equal(parsed.file, "export/daily_summary.csv");
  assert.equal(parsed.entries.length, 3);
});

test("a repeated upload replaces that day's foods and leaves other days alone", async () => {
  const { entries } = parseNutritionCsv(FITBEE);
  await storeFoodEntries(entries);
  await storeFoodEntries(entries.filter((e) => e.day === "2026-11-14"));
  await storeFoodEntries([]);
  const res = await getFoodEntries("2026-11-01", "2026-11-30");
  assert.equal(res.entries.length, 3);
  assert.equal(res.days_with_entries, 2);
  assert.equal(res.entries[2].food, "Salmon");
});

test("picks the daily summary file out of a zip", () => {
  const zip = zipSync({ "export/food_log.csv": strToU8(FOOD_LOG), "export/daily_summary.csv": strToU8(DAILY) });
  const parsed = parseNutritionUpload(zip, "fitbee.zip");
  assert.equal(parsed.file, "export/daily_summary.csv");
  assert.equal(parsed.days.length, 2);
});

test("reads Health Auto Export JSON", () => {
  const { metrics, nutrition } = parseHealthAutoExport(HAE);
  const steps = metrics.find((m) => m.metric === "step_count")!;
  assert.equal(steps.qty, 8000);
  const hr = metrics.find((m) => m.metric === "heart_rate")!;
  assert.equal(hr.qty, 60);
  assert.equal(nutrition.length, 1);
  assert.equal(nutrition[0].calories, 2050);
  assert.equal(nutrition[0].protein_g, 176);
  assert.equal(nutrition[0].fat_g, 61);
});

test("stores both sources and prefers the newest per day", async () => {
  await storeNutritionDays(parseNutritionCsv(DAILY).days, "fitbee_csv");
  let res: any = await getNutrition("2026-11-12", "2026-11-13");
  assert.equal(res.days.length, 2);
  assert.equal(res.days[1].source, "fitbee_csv");
  assert.equal(res.averages.calories, Math.round((2105 + 2050) / 2));

  await new Promise((r) => setTimeout(r, 20));
  const summary = await ingestHealthAutoExport(HAE);
  assert.equal(summary.nutrition_days, 1);
  res = await getNutrition("2026-11-12", "2026-11-13");
  assert.equal(res.days[1].source, "apple_health");
  assert.equal(res.days[1].fat_g, 61);

  const metrics = await getHealthMetrics("2026-11-01", "2026-11-30", ["weight_body_mass"]);
  assert.equal(metrics.weight_body_mass.days[0].value, 88.2);
  const available = await listHealthMetrics();
  assert.ok(available.some((m: any) => m.metric === "step_count"));
  const status = await nutritionStatus();
  assert.equal(status.days, 2);
  assert.ok(status.last_imports.some((i: any) => i.source === "health_auto_export"));
});

test("a later partial push doesn't wipe columns it doesn't send", async () => {
  await ingestHealthAutoExport({
    data: { metrics: [{ name: "dietary_energy", units: "kcal", data: [{ date: "2026-11-13 00:00:00 +0000", qty: 2200 }] }] },
  });
  const res: any = await getNutrition("2026-11-13", "2026-11-13");
  assert.equal(res.days[0].calories, 2200);
  assert.equal(res.days[0].protein_g, 176);
});
