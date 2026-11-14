import { ingestAuthorized } from "../../../../lib/auth";
import { readUpload, respond } from "../../../../lib/ingest";
import { parseStrongCsv, storeStrongSets } from "../../../../lib/strong";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    if (!(await ingestAuthorized(req))) return respond(req, false, "Not authorised: check the upload key.", {}, 401);
    const { bytes } = await readUpload(req);
    const { sets, skipped } = parseStrongCsv(new TextDecoder().decode(bytes));
    const summary = await storeStrongSets(sets);
    return respond(
      req,
      true,
      `Strong: saved ${summary.sets} sets from ${summary.sessions} sessions (${summary.from} to ${summary.to}).`,
      { ...summary, skipped_rows: skipped },
    );
  } catch (err) {
    console.error("strong upload failed", err);
    return respond(req, false, `Strong upload failed: ${(err as Error).message}`);
  }
}
