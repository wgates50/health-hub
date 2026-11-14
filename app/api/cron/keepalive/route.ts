import { json } from "../../../../lib/html";
import { refreshWhoopNow, whoopConnectionInfo } from "../../../../lib/whoop";

export const dynamic = "force-dynamic";

// Daily Vercel cron: refreshes the WHOOP token so the saved sign-in never goes stale.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const fromCron = secret
    ? req.headers.get("authorization") === `Bearer ${secret}`
    : (req.headers.get("user-agent") ?? "").startsWith("vercel-cron");
  if (!fromCron) return json({ ok: false }, 401);
  try {
    const info = await whoopConnectionInfo();
    if (!info.connected) return json({ ok: true, whoop: "not connected" });
    await refreshWhoopNow();
    return json({ ok: true, whoop: "refreshed" });
  } catch (err) {
    console.error("keepalive failed", err);
    return json({ ok: false, message: (err as Error).message }, 500);
  }
}
