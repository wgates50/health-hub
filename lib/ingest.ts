// Shared request handling for the upload endpoints.

import { appUrl } from "./config";
import { json } from "./html";

/** True for a normal HTML form post from the settings page. */
export function isBrowserForm(req: Request): boolean {
  return (req.headers.get("accept") ?? "").includes("text/html");
}

export function respond(req: Request, ok: boolean, message: string, data: Record<string, unknown> = {}, status = ok ? 200 : 400) {
  if (isBrowserForm(req)) {
    const url = new URL(`${appUrl()}/settings`);
    url.searchParams.set(ok ? "ok" : "error", message);
    return new Response(null, { status: 303, headers: { Location: url.toString() } });
  }
  return json({ ok, message, ...data }, status);
}

/** Reads an uploaded file from a multipart form (field "file") or the raw request body. */
export async function readUpload(req: Request): Promise<{ bytes: Uint8Array; filename: string }> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file") ?? [...form.values()].find((v) => typeof v !== "string");
    if (!file || typeof file === "string") throw new Error("No file was attached.");
    return { bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name || "upload" };
  }
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length === 0) throw new Error("The upload was empty.");
  return { bytes, filename: "upload" };
}
