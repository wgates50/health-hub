import { appUrl, setupStatus } from "../../../lib/config";
import { errorPage, esc, htmlPage } from "../../../lib/html";
import { OAuthError, createPendingRequest, validateAuthorizeRequest } from "../../../lib/oauth";
import { whoopAuthorizeUrl } from "../../../lib/whoop";

export const dynamic = "force-dynamic";

function redirectWithError(redirectUri: string, state: string | null, code: string, description: string) {
  const url = new URL(redirectUri);
  url.searchParams.set("error", code);
  url.searchParams.set("error_description", description);
  if (state) url.searchParams.set("state", state);
  url.searchParams.set("iss", appUrl());
  return Response.redirect(url.toString(), 302);
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const setup = setupStatus();
  if (!setup.database || !setup.whoopClientId || !setup.whoopClientSecret) {
    return errorPage(
      "Health Hub isn't set up yet",
      "Add the Neon database and the WHOOP_CLIENT_ID / WHOOP_CLIENT_SECRET environment variables in Vercel, redeploy, then try connecting again.",
      503,
    );
  }

  let result;
  try {
    result = await validateAuthorizeRequest(params);
  } catch (err) {
    if (err instanceof OAuthError) return errorPage("Can't connect this app", err.message, 400);
    console.error("authorize failed", err);
    return errorPage("Something went wrong", (err as Error).message, 500);
  }
  if (!result.ok) return redirectWithError(result.redirectUri, result.state, result.code, result.description);

  const pendingId = await createPendingRequest({
    kind: "mcp",
    client_id: result.client.client_id,
    redirect_uri: result.redirectUri,
    client_state: result.state,
    code_challenge: result.challenge,
    scope: result.scope,
    resource: result.resource,
  });
  const clientName = result.client.client_name || new URL(result.redirectUri).hostname;
  const returnHost = new URL(result.redirectUri).hostname;

  return htmlPage(
    "Connect to Health Hub",
    `<h1>Connect ${esc(clientName)} to your Health Hub</h1>
     <p>${esc(clientName)} is asking to read your WHOOP, Strong and FitBee data. It can't change anything.</p>
     <p>Sign in with WHOOP to confirm it's you.</p>
     <a class="btn" href="${esc(whoopAuthorizeUrl(pendingId))}">Continue with WHOOP</a>
     <p class="small">You'll be sent back to ${esc(returnHost)}. Didn't start this? Close this page.</p>`,
  );
}
