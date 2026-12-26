import { connection } from "next/server";
import { mcpEndpoint } from "@/app/mcp/endpoint";

// The protected-resource metadata of /mcp (RFC 9728), at the URL its 401 answers name.
// Read on each request, never prerendered: the settings come from the server's environment.
export async function GET() {
  await connection();
  return mcpEndpoint().metadata();
}
