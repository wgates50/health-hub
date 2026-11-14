import { SESSION_COOKIE, cookieFromRequest, rotateIngestKey, sessionValid } from "../../../../lib/auth";
import { appUrl } from "../../../../lib/config";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!(await sessionValid(cookieFromRequest(req, SESSION_COOKIE)))) {
    return new Response(null, { status: 303, headers: { Location: `${appUrl()}/login` } });
  }
  await rotateIngestKey();
  const url = new URL(`${appUrl()}/settings`);
  url.searchParams.set("ok", "New upload key made. Update your Strong shortcut and Health Auto Export with it.");
  return new Response(null, { status: 303, headers: { Location: url.toString() } });
}
