import { CORS_HEADERS, json } from "../../../lib/html";
import { authServerMetadata } from "../../../lib/oauth";

export const dynamic = "force-dynamic";

export function GET() {
  return json(authServerMetadata());
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
