import { setupStatus } from "../../lib/config";
import { errorPage } from "../../lib/html";
import { createPendingRequest } from "../../lib/oauth";
import { whoopAuthorizeUrl } from "../../lib/whoop";

export const dynamic = "force-dynamic";

export async function GET() {
  const setup = setupStatus();
  if (!setup.database || !setup.whoopClientId || !setup.whoopClientSecret) {
    return errorPage(
      "Health Hub isn't set up yet",
      "Add the Neon database and the WHOOP_CLIENT_ID / WHOOP_CLIENT_SECRET environment variables in Vercel, then redeploy.",
      503,
    );
  }
  try {
    const id = await createPendingRequest({
      kind: "web",
      client_id: null,
      redirect_uri: null,
      client_state: null,
      code_challenge: null,
      scope: null,
      resource: null,
    });
    return Response.redirect(whoopAuthorizeUrl(id), 302);
  } catch (err) {
    console.error("login failed", err);
    return errorPage("Couldn't start sign-in", (err as Error).message, 500);
  }
}
