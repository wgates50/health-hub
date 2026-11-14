import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { appUrl } from "../../../lib/config";
import { verifyAccessToken } from "../../../lib/oauth";
import { SERVER_INSTRUCTIONS, registerTools } from "../../../lib/tools";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const handler = createMcpHandler((server) => registerTools(server), {
  serverInfo: { name: "health-hub", version: "0.1.0" },
  instructions: SERVER_INSTRUCTIONS,
});

const authed = withMcpAuth(handler, async (_req, token) => verifyAccessToken(token), {
  required: true,
  resourceMetadataPath: "/.well-known/oauth-protected-resource/api/mcp",
  resourceUrl: appUrl(),
});

export { authed as DELETE, authed as GET, authed as POST };
