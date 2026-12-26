import { createConvexBackend } from "@/backend/convex-http";
import { createMcpEndpoint, type McpEndpoint } from "@/mcp/endpoint";
import { createTokenChecker } from "@/mcp/sign-in";

// The endpoint this server runs: the token checker the environment sets, over Convex. It is made on the first
// request, not when `next build` loads the routes; src/instrumentation.ts stops the server at start-up when a
// setting is missing.
let endpoint: McpEndpoint | undefined;

export const mcpEndpoint = (): McpEndpoint =>
  (endpoint ??= createMcpEndpoint({ tokens: createTokenChecker(process.env), backendFor: createConvexBackend }));
