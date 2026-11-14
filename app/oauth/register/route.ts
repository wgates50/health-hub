import { CORS_HEADERS, json } from "../../../lib/html";
import { OAuthError, registerClient } from "../../../lib/oauth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_client_metadata", error_description: "Body must be JSON" }, 400);
  }
  try {
    return json(await registerClient(body), 201);
  } catch (err) {
    if (err instanceof OAuthError) return json({ error: err.code, error_description: err.message }, 400);
    console.error("register failed", err);
    return json({ error: "server_error", error_description: (err as Error).message }, 500);
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
