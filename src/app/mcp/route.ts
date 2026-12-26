import { mcpEndpoint } from "./endpoint";

// Transport adapter only: every method goes to the /mcp endpoint, which signs the owner in (src/mcp/endpoint.ts).
const handle = (request: Request) => mcpEndpoint().mcp(request);

export { handle as GET, handle as POST, handle as DELETE };
