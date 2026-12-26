import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createTodoServer, type BackendPort } from "../src/todo-tools";
import { createTestBackend } from "./convex-test-backend";

// The tool result is JSON whose shape each test asserts on.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ToolResult = { isError: boolean; data: any };

/**
 * An Agent connected to the Todo tools over an in-memory MCP client, as one Claude client: every request carries
 * the auth info the /mcp endpoint gives a signed-in request, with this client id. It gets a fresh test backend
 * unless one is passed in: two Agents on one backend are two Claude clients on one store.
 */
export async function connectAgent({
  backend = createTestBackend(),
  clientId = "test-client",
}: { backend?: BackendPort; clientId?: string } = {}) {
  const server = createTodoServer({ backend });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const send = clientTransport.send.bind(clientTransport);
  clientTransport.send = (message, options) => send(message, { ...options, authInfo: { token: "test-token", clientId, scopes: [] } });
  await server.connect(serverTransport);
  const client = new Client({ name: "test-agent", version: "0" });
  await client.connect(clientTransport);

  // Every tool that returns times needs the owner's zone. A test passes `timezone: undefined` to leave it out.
  const needsTimezone = ["find_todos", "save_todos", "find_activity"];

  async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const withZone = needsTimezone.includes(name) ? { timezone: "UTC", ...args } : args;
    const result = await client.callTool({ name, arguments: withZone });
    const text = (result.content as { type: string; text: string }[])[0].text;
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // not JSON: an SDK-level refusal message
    }
    return { isError: result.isError === true, data };
  }

  return { call, client, backend };
}
