import { SESSION_COOKIE, clearSessionCookieHeader, cookieFromRequest, destroySession } from "../../lib/auth";
import { appUrl } from "../../lib/config";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    await destroySession(cookieFromRequest(req, SESSION_COOKIE));
  } catch {
    // Signing out should always clear the cookie.
  }
  return new Response(null, { status: 303, headers: { Location: `${appUrl()}/`, "Set-Cookie": clearSessionCookieHeader() } });
}
