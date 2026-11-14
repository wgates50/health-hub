import { CORS_HEADERS, json } from "../../../lib/html";
import { authServerMetadata } from "../../../lib/oauth";

export const dynamic = "force-dynamic";

// Some clients look here before trying the RFC 8414 path.
export function GET() {
  return json(authServerMetadata());
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
