// Tiny HTML responses for OAuth screens served from route handlers.

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const STYLE = `
  :root { color-scheme: light dark; --bg:#f6f5f2; --card:#fff; --ink:#1b1b1a; --muted:#6b6a66; --accent:#1f6f5c; --line:#e3e1dc; }
  @media (prefers-color-scheme: dark) { :root { --bg:#141414; --card:#1d1d1c; --ink:#f0efea; --muted:#a3a19b; --accent:#5cc3a6; --line:#2e2d2b; } }
  * { box-sizing: border-box; }
  body { margin:0; font: 16px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background:var(--bg); color:var(--ink); }
  main { max-width: 460px; margin: 12vh auto; padding: 0 20px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:16px; padding:28px; }
  h1 { font-size: 22px; margin: 0 0 8px; letter-spacing: -0.01em; }
  p { color: var(--muted); margin: 0 0 16px; }
  .btn { display:inline-block; background:var(--accent); color:#fff; text-decoration:none; padding:12px 18px; border-radius:10px; font-weight:600; }
  .small { font-size: 13px; color: var(--muted); margin-top: 18px; }
  code { font-size: 13px; word-break: break-all; }
`;

export function htmlPage(title: string, body: string, status = 200): Response {
  const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title><style>${STYLE}</style></head>
<body><main><div class="card">${body}</div></main></body></html>`;
  return new Response(doc, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY" },
  });
}

export function errorPage(title: string, message: string, status = 400): Response {
  return htmlPage(title, `<h1>${esc(title)}</h1><p>${esc(message)}</p><p class="small"><a href="/">Back to Health Hub</a></p>`, status);
}

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS, ...extraHeaders },
  });
}
