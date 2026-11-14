import { ingestAuthorized } from "../../../../lib/auth";
import { json } from "../../../../lib/html";
import { ingestHealthAutoExport } from "../../../../lib/nutrition";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Health Auto Export → REST API automation (JSON format).
export async function POST(req: Request) {
  try {
    if (!(await ingestAuthorized(req))) return json({ ok: false, message: "Not authorised: check the upload key." }, 401);
    let payload: unknown;
    try {
      payload = await req.json();
    } catch {
      return json({ ok: false, message: "Send JSON (set the export format to JSON in Health Auto Export)." }, 400);
    }
    const summary = await ingestHealthAutoExport(payload);
    return json({ ok: true, ...summary });
  } catch (err) {
    console.error("health ingest failed", err);
    return json({ ok: false, message: (err as Error).message }, 500);
  }
}
