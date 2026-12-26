import { WebStandardStreamableHTTPServerTransport, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/server";
import { createTodoServer, type BackendPort } from "../todo-tools";
import type { TokenChecker } from "./sign-in";

// The /mcp endpoint: an OAuth protected resource that only the owner can use. It serves the Todo tools over stateless
// Streamable HTTP (ADR-0007): each POST stands alone, carries its token and gets a fresh server, whose store is reached
// with that token. The server keeps no MCP sessions, so a deploy or restart breaks no client. No Todo behaviour lives here.

const rpcError = (status: number, code: number, message: string, headers?: HeadersInit) =>
  Response.json({ jsonrpc: "2.0", error: { code, message }, id: null }, { status, headers });

export type McpEndpoint = {
  /** Serves an MCP request from the owner; refuses anyone else. */
  mcp(request: Request): Promise<Response>;
  /** The RFC 9728 protected-resource metadata document, which tells a client where to sign in. */
  metadata(): Response;
};

/**
 * The endpoint, given its token checker and the store's adapter for a token (`createConvexBackend` in production),
 * so tests supply a key made for the test and an in-memory store.
 */
export function createMcpEndpoint({ tokens, backendFor }: { tokens: TokenChecker; backendFor: (token: string) => BackendPort }): McpEndpoint {
  const metadataUrl = getOAuthProtectedResourceMetadataUrl(new URL(tokens.resource));
  const challenge = { "WWW-Authenticate": `Bearer resource_metadata="${metadataUrl}"` };

  return {
    metadata: () =>
      Response.json({ resource: tokens.resource, authorization_servers: [tokens.issuer], bearer_methods_supported: ["header"] }),

    async mcp(request) {
      // No session means no stream to open with GET and nothing to end with DELETE.
      if (request.method !== "POST") return rpcError(405, -32000, "Method not allowed: send each request as a POST.", { Allow: "POST" });
      const verdict = await tokens.check(request.headers.get("authorization"));
      switch (verdict.status) {
        case 200:
          return serve(request, verdict, backendFor(verdict.token));
        case 401:
          return new Response(null, { status: 401, headers: challenge });
        case 403:
          return rpcError(403, -32000, "Forbidden: this server serves its owner only.");
        case 503:
          return rpcError(503, -32000, "The sign-in service's keys could not be fetched: try again later.");
      }
    },
  };
}

/** Serves one request on a server made for it; the Todo tools read the Claude client from its auth info. */
async function serve(request: Request, { token, clientId }: { token: string; clientId: string }, backend: BackendPort): Promise<Response> {
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await createTodoServer({ backend }).connect(transport);
  return transport.handleRequest(request, { authInfo: { token, clientId, scopes: [] } });
}
