import { NotOwnerError, claimOrVerifyOwner, createSession, sessionCookieHeader } from "../../../../../lib/auth";
import { WHOOP_API_BASE, appUrl } from "../../../../../lib/config";
import { errorPage } from "../../../../../lib/html";
import { consumePendingRequest, issueAuthCode } from "../../../../../lib/oauth";
import { exchangeWhoopCode, saveWhoopTokens } from "../../../../../lib/whoop";

export const dynamic = "force-dynamic";

function backToClient(redirectUri: string, params: Record<string, string | null>) {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  url.searchParams.set("iss", appUrl());
  return Response.redirect(url.toString(), 302);
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const state = params.get("state") ?? "";
  const pending = state ? await consumePendingRequest(state) : null;
  if (!pending) {
    return errorPage("This sign-in link has expired", "Start again from Claude, or open Health Hub and sign in.", 400);
  }

  const whoopError = params.get("error");
  if (whoopError || !params.get("code")) {
    const description = params.get("error_description") || "WHOOP sign-in was cancelled.";
    if (pending.kind === "mcp" && pending.redirect_uri) {
      return backToClient(pending.redirect_uri, { error: "access_denied", error_description: description, state: pending.client_state });
    }
    return errorPage("WHOOP sign-in didn't finish", description);
  }

  try {
    const tokens = await exchangeWhoopCode(params.get("code")!);
    // Check who signed in before storing anything.
    const profileRes = await fetch(`${WHOOP_API_BASE}/v2/user/profile/basic`, {
      headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!profileRes.ok) throw new Error(`Couldn't read your WHOOP profile (${profileRes.status}).`);
    const profile = await profileRes.json();
    await claimOrVerifyOwner(profile);
    await saveWhoopTokens(tokens);

    if (pending.kind === "mcp" && pending.redirect_uri) {
      const code = await issueAuthCode(pending);
      return backToClient(pending.redirect_uri, { code, state: pending.client_state });
    }

    const session = await createSession();
    return new Response(null, {
      status: 302,
      headers: { Location: `${appUrl()}/settings`, "Set-Cookie": sessionCookieHeader(session.value, session.maxAge) },
    });
  } catch (err) {
    if (err instanceof NotOwnerError) {
      if (pending.kind === "mcp" && pending.redirect_uri) {
        return backToClient(pending.redirect_uri, { error: "access_denied", error_description: err.message, state: pending.client_state });
      }
      return errorPage("Not your Health Hub", err.message, 403);
    }
    console.error("whoop callback failed", err);
    return errorPage("Couldn't finish connecting WHOOP", (err as Error).message, 500);
  }
}
