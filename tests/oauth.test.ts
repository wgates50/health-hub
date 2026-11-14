import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { useMemoryDb } from "./helpers";
import {
  OAuthError,
  authServerMetadata,
  consumePendingRequest,
  createPendingRequest,
  exchangeCode,
  getClient,
  issueAuthCode,
  redirectUriAllowed,
  refreshAccess,
  registerClient,
  validateAuthorizeRequest,
  verifyAccessToken,
} from "../lib/oauth";
import { claimOrVerifyOwner, NotOwnerError } from "../lib/auth";

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const realFetch = globalThis.fetch;

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

before(async () => {
  await useMemoryDb();
});

after(() => {
  globalThis.fetch = realFetch;
});

test("metadata points at this app", () => {
  const m = authServerMetadata();
  assert.equal(m.issuer, "https://hub.example.com");
  assert.equal(m.token_endpoint, "https://hub.example.com/oauth/token");
  assert.deepEqual(m.code_challenge_methods_supported, ["S256"]);
  assert.equal(m.client_id_metadata_document_supported, true);
});

test("only Claude and loopback redirects are allowed", () => {
  assert.ok(redirectUriAllowed(CLAUDE_CALLBACK));
  assert.ok(redirectUriAllowed("https://claude.com/api/mcp/auth_callback"));
  assert.ok(redirectUriAllowed("http://localhost:6274/oauth/callback"));
  assert.ok(!redirectUriAllowed("https://evil.example/callback"));
  assert.ok(!redirectUriAllowed("http://claude.ai/api/mcp/auth_callback"));
  assert.ok(!redirectUriAllowed("https://claude.ai.evil.example/cb"));
});

test("dynamic client registration rejects other redirect hosts", async () => {
  await assert.rejects(registerClient({ redirect_uris: ["https://evil.example/cb"] }), OAuthError);
  await assert.rejects(registerClient({}), OAuthError);
});

async function fullFlow(clientId: string, clientRedirect: string) {
  const { verifier, challenge } = pkce();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: clientRedirect,
    state: "client-state-123",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: "https://hub.example.com/api/mcp",
  });
  const v = await validateAuthorizeRequest(params);
  assert.ok(v.ok);
  if (!v.ok) throw new Error("unreachable");
  const id = await createPendingRequest({
    kind: "mcp",
    client_id: v.client.client_id,
    redirect_uri: v.redirectUri,
    client_state: v.state,
    code_challenge: v.challenge,
    scope: v.scope,
    resource: v.resource,
  });
  const pending = await consumePendingRequest(id);
  assert.ok(pending);
  assert.equal(await consumePendingRequest(id), null, "pending request is one-time");
  const code = await issueAuthCode(pending!);
  return { code, verifier, challenge };
}

test("full authorization code flow with PKCE and refresh rotation", async () => {
  const reg = await registerClient({ redirect_uris: [CLAUDE_CALLBACK], client_name: "Claude", token_endpoint_auth_method: "none" });
  assert.ok(reg.client_id.startsWith("hh_"));
  assert.equal((reg as any).client_secret, undefined);
  const client = await getClient(reg.client_id);
  const { code, verifier } = await fullFlow(reg.client_id, CLAUDE_CALLBACK);

  const wrong = new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: pkce().verifier, redirect_uri: CLAUDE_CALLBACK });
  await assert.rejects(exchangeCode(client, wrong), /PKCE|invalid/);

  // The failed attempt used up the code, so run the flow again.
  const second = await fullFlow(reg.client_id, CLAUDE_CALLBACK);
  const tokens = await exchangeCode(
    client,
    new URLSearchParams({ grant_type: "authorization_code", code: second.code, code_verifier: second.verifier, redirect_uri: CLAUDE_CALLBACK }),
  );
  assert.equal(tokens.token_type, "Bearer");
  await assert.rejects(
    exchangeCode(client, new URLSearchParams({ code: second.code, code_verifier: second.verifier })),
    /invalid or has expired/,
    "codes are single use",
  );

  const info = await verifyAccessToken(tokens.access_token);
  assert.equal(info?.clientId, reg.client_id);
  assert.equal(info?.resource?.toString(), "https://hub.example.com/api/mcp");
  assert.equal(await verifyAccessToken("nope"), undefined);

  const refreshed = await refreshAccess(client, new URLSearchParams({ refresh_token: tokens.refresh_token }));
  assert.notEqual(refreshed.access_token, tokens.access_token);
  await assert.rejects(refreshAccess(client, new URLSearchParams({ refresh_token: tokens.refresh_token })), /invalid/, "old refresh token is revoked");
  assert.ok(await verifyAccessToken(refreshed.access_token));
  void verifier;
});

test("confidential clients must send their secret", async () => {
  const reg: any = await registerClient({ redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: "client_secret_post" });
  assert.ok(reg.client_secret);
  const { authenticateClient } = await import("../lib/oauth");
  const req = new Request("https://hub.example.com/oauth/token", { method: "POST" });
  await assert.rejects(authenticateClient(req, new URLSearchParams({ client_id: reg.client_id })), /authentication failed/);
  const ok = await authenticateClient(req, new URLSearchParams({ client_id: reg.client_id, client_secret: reg.client_secret }));
  assert.equal(ok.client_id, reg.client_id);
  const basic = new Request("https://hub.example.com/oauth/token", {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${reg.client_id}:${reg.client_secret}`).toString("base64")}` },
  });
  assert.equal((await authenticateClient(basic, new URLSearchParams())).client_id, reg.client_id);
});

test("client ID metadata documents (CIMD) are fetched and checked", async () => {
  const docUrl = "https://claude.ai/oauth/mcp-oauth-client-metadata";
  globalThis.fetch = (async (input: any) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === docUrl) {
      return new Response(JSON.stringify({ client_id: docUrl, client_name: "Claude", redirect_uris: [CLAUDE_CALLBACK] }), {
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(input);
  }) as typeof fetch;
  const { code, verifier } = await fullFlow(docUrl, CLAUDE_CALLBACK);
  const client = await getClient(docUrl);
  assert.equal(client.kind, "cimd");
  const tokens = await exchangeCode(client, new URLSearchParams({ code, code_verifier: verifier, redirect_uri: CLAUDE_CALLBACK }));
  assert.ok(await verifyAccessToken(tokens.access_token));

  await assert.rejects(getClient("https://evil.example/client.json"), /aren't allowed/);
  globalThis.fetch = realFetch;
});

test("authorize rejects a redirect URI the client didn't register", async () => {
  const reg = await registerClient({ redirect_uris: [CLAUDE_CALLBACK] });
  const params = new URLSearchParams({ client_id: reg.client_id, redirect_uri: "https://claude.com/other", response_type: "code" });
  await assert.rejects(validateAuthorizeRequest(params), /doesn't match/);
  const noPkce = new URLSearchParams({ client_id: reg.client_id, redirect_uri: CLAUDE_CALLBACK, response_type: "code" });
  const res = await validateAuthorizeRequest(noPkce);
  assert.equal(res.ok, false);
});

test("first WHOOP sign-in claims the hub; other accounts are refused", async () => {
  const owner = await claimOrVerifyOwner({ user_id: 12345, first_name: "Will" });
  assert.equal(owner.user_id, "12345");
  await claimOrVerifyOwner({ user_id: 12345 });
  await assert.rejects(claimOrVerifyOwner({ user_id: 999 }), NotOwnerError);
});
