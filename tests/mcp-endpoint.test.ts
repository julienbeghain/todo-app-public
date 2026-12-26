import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpEndpoint } from "../src/mcp/endpoint";
import { createTokenChecker, readSignInSettings } from "../src/mcp/sign-in";
import { createTestBackend } from "./convex-test-backend";

// Seam 2: the /mcp endpoint called as a function with a `Request`. Tokens are signed by a key made for the test,
// and the token checker fetches that key's public key set from a data: URL, as it fetches AuthKit's.

const ISSUER = "https://auth.test";
const RESOURCE = "https://todo.test/mcp";
const METADATA_URL = "https://todo.test/.well-known/oauth-protected-resource/mcp";
const OWNER = process.env.OWNER_ID!;

const signing = await generateKeyPair("RS256");
const keySet = { keys: [{ ...(await exportJWK(signing.publicKey)), kid: "test", alg: "RS256", use: "sig" }] };
const KEY_SET_URL = `data:application/json;base64,${btoa(JSON.stringify(keySet))}`;

// A key the key set does not hold, for a bad signature.
const other = await generateKeyPair("RS256");

type TokenOptions = { key?: CryptoKey; kid?: string; issuer?: string; audience?: string; subject?: string; expiresAt?: number | string | null; claims?: JWTPayload };

/** A token as the issuer would sign it for the owner, unless told otherwise. */
function token({ key = signing.privateKey, kid = "test", issuer = ISSUER, audience = RESOURCE, subject = OWNER, expiresAt = "5m", claims = {} }: TokenOptions = {}) {
  const jwt = new SignJWT({ client_id: "test-client", ...claims }).setProtectedHeader({ alg: "RS256", kid }).setIssuer(issuer).setAudience(audience).setSubject(subject).setIssuedAt();
  return (expiresAt === null ? jwt : jwt.setExpirationTime(expiresAt)).sign(key);
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
};

/** An MCP initialize request, as a client sends it, with this `Authorization` header. */
const initialize = (authorization?: string) =>
  new Request(RESOURCE, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(authorization && { Authorization: authorization }) },
    body: JSON.stringify(INITIALIZE),
  });

const ENV = { AUTH_ISSUER: ISSUER, AUTH_JWKS: KEY_SET_URL, AUTH_AUDIENCE: RESOURCE, OWNER_ID: OWNER };

/** The endpoint over a fresh test store, with the tokens it forwards to the store. */
function endpoint(env: Record<string, string> = ENV) {
  const backend = createTestBackend();
  const forwarded: (string | undefined)[] = [];
  const { mcp, metadata } = createMcpEndpoint({
    tokens: createTokenChecker(env),
    backendFor: (token) => (forwarded.push(token), backend),
  });
  return { mcp, metadata, forwarded };
}

describe("the protected-resource metadata", () => {
  it("names the resource, the authorization server and header-only bearer tokens", async () => {
    const response = endpoint().metadata();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ resource: RESOURCE, authorization_servers: [ISSUER], bearer_methods_supported: ["header"] });
  });
});

describe("the sign-in settings", () => {
  it.each(Object.keys(ENV))("stop the server when %s is missing, naming it", (name) => {
    const env: Record<string, string | undefined> = { ...ENV, [name]: undefined };
    expect(() => readSignInSettings(env)).toThrow(name);
    expect(() => createTokenChecker(env)).toThrow(name);
  });

  it("name every missing setting at once", () => {
    expect(() => readSignInSettings({})).toThrow(/AUTH_ISSUER, AUTH_JWKS, AUTH_AUDIENCE, OWNER_ID/);
  });

  it("count an empty setting as missing", () => {
    expect(() => readSignInSettings({ ...ENV, OWNER_ID: "" })).toThrow("OWNER_ID");
  });
});

describe("a request without the owner's sign-in", () => {
  const expectChallenge = (response: Response) => {
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${METADATA_URL}"`);
  };

  it("gets 401 with the metadata URL when it carries no token", async () => {
    const { mcp, forwarded } = endpoint();
    expectChallenge(await mcp(initialize()));
    expectChallenge(await mcp(initialize("Bearer ")));
    expectChallenge(await mcp(initialize(`Basic ${btoa("owner:secret")}`)));
    expect(forwarded).toEqual([]);
  });

  it.each<[string, TokenOptions]>([
    ["a bad signature", { key: other.privateKey }],
    ["a key the key set does not hold", { key: other.privateKey, kid: "other" }],
    ["a wrong issuer", { issuer: "https://other-auth.test" }],
    ["a wrong audience", { audience: "https://other.test/mcp" }],
    ["the issuer's own audience, not the resource", { audience: ISSUER }],
    ["an expired token", { expiresAt: Math.floor(Date.now() / 1000) - 60 }],
    ["a token with no expiry", { expiresAt: null }],
    ["an agent-profile token", { claims: { sub_profile: "ai_agent" } }],
    ["a token with no client id", { claims: { client_id: undefined } }],
    ["a token with an empty client id", { claims: { client_id: "" } }],
  ])("gets 401 with the metadata URL for %s", async (_, options) => {
    const { mcp, forwarded } = endpoint();
    expectChallenge(await mcp(initialize(`Bearer ${await token(options)}`)));
    expect(forwarded).toEqual([]);
  });

  it("gets 401 for a token that is not a JWT", async () => {
    const { mcp } = endpoint();
    expectChallenge(await mcp(initialize("Bearer not-a-token")));
  });

  it("gets 401 for a token signed with an algorithm other than RS256, even by a key the key set holds", async () => {
    // A key set entry with no `alg`, as an issuer may publish it, does not pin the algorithm by itself.
    const pss = await generateKeyPair("PS256");
    const keys = { keys: [{ ...(await exportJWK(pss.publicKey)), kid: "pss" }] };
    const { mcp } = endpoint({ ...ENV, AUTH_JWKS: `data:application/json;base64,${btoa(JSON.stringify(keys))}` });
    const signed = await new SignJWT({}).setProtectedHeader({ alg: "PS256", kid: "pss" }).setIssuer(ISSUER).setAudience(RESOURCE).setSubject(OWNER).setExpirationTime("5m").sign(pss.privateKey);
    expectChallenge(await mcp(initialize(`Bearer ${signed}`)));
  });

  it("gets 403 with a valid token for another user", async () => {
    const { mcp, forwarded } = endpoint();
    const response = await mcp(initialize(`Bearer ${await token({ subject: "user_someone_else" })}`));
    expect(response.status).toBe(403);
    expect(forwarded).toEqual([]);
  });
});

describe("a request while the key set cannot be fetched", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each<[string, () => Promise<Response>]>([
    ["the network fails", () => Promise.reject(new TypeError("fetch failed"))],
    ["the key set answers 500", async () => new Response("down", { status: 500 })],
    ["the key set is not JSON", async () => new Response("<html>", { status: 200 })],
  ])("gets 503, not 401, when %s", async (_, answer) => {
    vi.stubGlobal("fetch", answer);
    const { mcp, forwarded } = endpoint({ ...ENV, AUTH_JWKS: "https://auth.test/oauth2/jwks" });
    const response = await mcp(initialize(`Bearer ${await token()}`));
    expect(response.status).toBe(503);
    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(forwarded).toEqual([]);
  });
});

describe("a request with the owner's token", () => {
  /** An MCP client whose requests go to the endpoint function, with this bearer token. */
  async function connect(mcp: (request: Request) => Promise<Response>, bearer: string) {
    const client = new Client({ name: "test", version: "0" });
    const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
      requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
      fetch: (url, init) => mcp(new Request(url, init)),
    });
    await client.connect(transport);
    return client;
  }

  it("reaches the Todo tools, and the token is the one forwarded to the store", async () => {
    const { mcp, forwarded } = endpoint();
    const owner = await token();
    const client = await connect(mcp, owner);
    const saved = await client.callTool({ name: "save_todos", arguments: { timezone: "UTC", reason: "test", todos: [{ title: "buy milk" }] } });
    expect(saved.isError).toBeFalsy();
    const found = await client.callTool({ name: "find_todos", arguments: { timezone: "UTC" } });
    expect((found.content as { text: string }[])[0].text).toContain("buy milk");
    expect(forwarded.length).toBeGreaterThan(0);
    expect(new Set(forwarded)).toEqual(new Set([owner]));
    await client.close();
  });

  /** A JSON-RPC request with no session id, as each request of a stateless client is, with the owner's token. */
  const alone = (bearer: string, method: string, params: object) =>
    new Request(RESOURCE, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "Mcp-Protocol-Version": "2025-06-18",
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });

  it("serves each POST on its own, with no session id, and forwards each request's own token", async () => {
    const { mcp, forwarded } = endpoint();
    const first = await token({ claims: { jti: "first", client_id: "client-a" } });
    const second = await token({ claims: { jti: "second", client_id: "client-a" } });

    const started = await mcp(initialize(`Bearer ${first}`));
    expect(started.status).toBe(200);
    expect(started.headers.get("mcp-session-id")).toBeNull();

    const saved = await mcp(alone(first, "tools/call", { name: "save_todos", arguments: { timezone: "UTC", reason: "test", todos: [{ title: "buy milk" }] } }));
    expect(saved.status).toBe(200);
    expect(saved.headers.get("mcp-session-id")).toBeNull();
    const found = await mcp(alone(second, "tools/call", { name: "find_todos", arguments: { timezone: "UTC" } }));
    expect(found.status).toBe(200);
    expect(found.headers.get("mcp-session-id")).toBeNull();
    expect(await found.text()).toContain("buy milk");
    expect(forwarded).toEqual([first, first, second]);
  });

  it("serves a client that still sends a session id from before a restart", async () => {
    const { mcp } = endpoint();
    const request = alone(await token(), "tools/list", {});
    request.headers.set("Mcp-Session-Id", "from-the-server-before-the-restart");
    const response = await mcp(request);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("save_todos");
  });

  it("checks every request on its own: one signed in does not let the next in", async () => {
    const { mcp, forwarded } = endpoint();
    const owner = await token();
    expect((await mcp(alone(owner, "tools/list", {}))).status).toBe(200);
    const unsigned = alone(owner, "tools/list", {});
    unsigned.headers.delete("authorization");
    expect((await mcp(unsigned)).status).toBe(401);
    expect((await mcp(alone(await token({ subject: "user_someone_else" }), "tools/list", {}))).status).toBe(403);
    expect(forwarded).toEqual([owner]);
  });
});

describe("a GET or a DELETE", () => {
  it.each(["GET", "DELETE"])("%s gets 405, with or without the owner's token", async (method) => {
    const { mcp, forwarded } = endpoint();
    for (const authorization of [`Bearer ${await token()}`, undefined]) {
      const response = await mcp(new Request(RESOURCE, { method, headers: { Accept: "text/event-stream", ...(authorization && { Authorization: authorization }) } }));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
    expect(forwarded).toEqual([]);
  });
});
