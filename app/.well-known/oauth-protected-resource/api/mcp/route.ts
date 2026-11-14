import { metadataCorsOptionsRequestHandler, protectedResourceHandler } from "mcp-handler";
import { appUrl, mcpResourceUrl } from "../../../../../lib/config";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return protectedResourceHandler({ authServerUrls: [appUrl()], resourceUrl: mcpResourceUrl() })(req);
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
