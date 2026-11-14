import { CORS_HEADERS, json } from "../../../lib/html";
import { OAuthError, authenticateClient, exchangeCode, refreshAccess } from "../../../lib/oauth";

export const dynamic = "force-dynamic";

async function readForm(req: Request): Promise<URLSearchParams> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await req.json()) as Record<string, unknown>;
    return new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)]));
  }
  return new URLSearchParams(await req.text());
}

export async function POST(req: Request) {
  try {
    const form = await readForm(req);
    const client = await authenticateClient(req, form);
    const grant = form.get("grant_type");
    if (grant === "authorization_code") return json(await exchangeCode(client, form), 200, { Pragma: "no-cache" });
    if (grant === "refresh_token") return json(await refreshAccess(client, form), 200, { Pragma: "no-cache" });
    throw new OAuthError("unsupported_grant_type", `Unsupported grant_type: ${grant}`);
  } catch (err) {
    if (err instanceof OAuthError) return json({ error: err.code, error_description: err.message }, err.status);
    console.error("token failed", err);
    return json({ error: "server_error", error_description: (err as Error).message }, 500);
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
