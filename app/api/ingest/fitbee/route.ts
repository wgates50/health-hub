import { ingestAuthorized } from "../../../../lib/auth";
import { logIngest } from "../../../../lib/db";
import { readUpload, respond } from "../../../../lib/ingest";
import { parseNutritionUpload, storeFoodEntries, storeNutritionDays } from "../../../../lib/nutrition";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    if (!(await ingestAuthorized(req))) return respond(req, false, "Not authorised: check the upload key.", {}, 401);
    const { bytes, filename } = await readUpload(req);
    const parsed = parseNutritionUpload(bytes, filename);
    const stored = await storeNutritionDays(parsed.days, "fitbee_csv");
    const foods = await storeFoodEntries(parsed.entries);
    const summary = { file: parsed.file, days: stored.days, foods: foods.entries, from: stored.from, to: stored.to, columns: parsed.mapping, date_column: parsed.dateColumn };
    await logIngest("fitbee_csv", summary);
    return respond(req, true, `FitBee: saved ${stored.days} days (${stored.from} to ${stored.to}) from ${parsed.file}.`, summary);
  } catch (err) {
    console.error("fitbee upload failed", err);
    return respond(req, false, `FitBee upload failed: ${(err as Error).message}`);
  }
}
