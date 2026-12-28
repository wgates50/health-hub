import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { before, test } from "node:test";
import { useMemoryDb } from "./helpers";
import { createPendingRequest, consumePendingRequest, exchangeCode, getClient, issueAuthCode, registerClient } from "../lib/oauth";
import { parseStrongCsv, storeStrongSets } from "../lib/strong";

let POST: (req: Request) => Promise<Response>;
let token = "";

async function rpc(method: string, params: unknown, auth = true, id = 1) {
  const res = await POST(
    new Request("https://hub.example.com/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(auth ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }),
  );
  const text = await res.text();
  const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
  const body = dataLine ? JSON.parse(dataLine.slice(6)) : text ? JSON.parse(text) : null;
  return { res, body };
}

before(async () => {
  await useMemoryDb();
  POST = (await import("../app/api/mcp/route")).POST as any;
  const reg = await registerClient({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const id = await createPendingRequest({
    kind: "mcp",
    client_id: reg.client_id,
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    client_state: "s",
    code_challenge: challenge,
    scope: "health:read",
    resource: "https://hub.example.com/api/mcp",
  });
  const code = await issueAuthCode((await consumePendingRequest(id))!);
  const tokens = await exchangeCode(await getClient(reg.client_id), new URLSearchParams({ code, code_verifier: verifier }));
  token = tokens.access_token;
  await storeStrongSets(
    parseStrongCsv(`Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE
2026-11-10 18:04:31,Legs A,1h,Squat (Barbell),1,120,5,0,0,,,
`).sets,
  );
});

test("unauthenticated requests get a 401 pointing at the resource metadata", async () => {
  const { res } = await rpc("tools/list", {}, false);
  assert.equal(res.status, 401);
  const challenge = res.headers.get("www-authenticate") ?? "";
  assert.match(challenge, /resource_metadata="https:\/\/hub\.example\.com\/\.well-known\/oauth-protected-resource\/api\/mcp"/);
});

test("initialize, list tools and call one", async () => {
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.res.status, 200, JSON.stringify(init.body));
  assert.equal(init.body.result.serverInfo.name, "health-hub");
  assert.match(init.body.result.instructions, /Health Hub/);

  const list = await rpc("tools/list", {}, true, 2);
  const names = list.body.result.tools.map((t: any) => t.name).sort();
  assert.deepEqual(names, [
    "get_apple_health_metrics",
    "get_daily_overview",
    "get_data_status",
    "get_exercise_history",
    "get_food_entries",
    "get_lifting_sessions",
    "get_nutrition",
    "get_personal_records",
    "get_recovery",
    "get_sleep",
    "get_strain",
    "get_today",
    "get_whoop_profile",
    "get_whoop_workouts",
    "list_exercises",
  ]);

  const call = await rpc("tools/call", { name: "get_personal_records", arguments: { exercise: "squat" } }, true, 3);
  const payload = JSON.parse(call.body.result.content[0].text);
  assert.equal(payload.records[0].heaviest.weight, 120);

  const whoop = await rpc("tools/call", { name: "get_recovery", arguments: {} }, true, 4);
  assert.equal(whoop.body.result.isError, true);
  assert.match(whoop.body.result.content[0].text, /WHOOP isn't connected/);

  const bad = await rpc("tools/call", { name: "get_nutrition", arguments: { start_date: "14/11/2026" } }, true, 5);
  assert.ok(bad.body.error || bad.body.result?.isError, "bad dates are rejected");
});
