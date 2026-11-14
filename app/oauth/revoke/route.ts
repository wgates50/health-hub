import { CORS_HEADERS } from "../../../lib/html";
import { revokeToken } from "../../../lib/oauth";

export const dynamic = "force-dynamic";

// RFC 7009: always answer 200, even for unknown tokens.
export async function POST(req: Request) {
  try {
    const form = new URLSearchParams(await req.text());
    const token = form.get("token");
    if (token) await revokeToken(token);
  } catch (err) {
    console.error("revoke failed", err);
  }
  return new Response(null, { status: 200, headers: CORS_HEADERS });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
