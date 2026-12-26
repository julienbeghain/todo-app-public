/** A Scenario: a starting state, a request in plain words, and the end state the app must reach. */
export type Scenario = {
  name: string;
  /** Tool calls that build the starting state, made through the app's own tools before the Agent runs. */
  seed?: { tool: string; args: Record<string, unknown> }[];
  /** What the owner says, in plain words. */
  request: string;
  /** Tools the Agent may call. Defaults to everything except deletion. */
  allowedTools?: string[];
  /** Checks the end state through `ctx.call`; returns one reason per failure, empty when it passed. */
  check(ctx: CheckContext): Promise<string[]>;
};

export type ClaudeOutcome = { result: string; isError: boolean; denied: string[]; costUsd: number };

export type CheckContext = {
  /** Calls an app tool (`find_todos`, `find_activity`) and returns its parsed JSON. Never read tables. */
  call(tool: string, args: Record<string, unknown>): Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** ISO instant taken after seeding: pass it to `find_activity` to see only the Agent's changes. */
  since: string;
  outcome: ClaudeOutcome;
};

export const SERVER_NAME = "todo";
export const DEFAULT_ALLOWED_TOOLS = ["find_todos", "save_todos", "list_labels", "find_activity"];

export function claudeArgs(scenario: Scenario, mcpConfigPath: string, model: string): string[] {
  const allowed = (scenario.allowedTools ?? DEFAULT_ALLOWED_TOOLS).map((t) => `mcp__${SERVER_NAME}__${t}`);
  return [
    "-p", scenario.request,
    "--mcp-config", mcpConfigPath,
    "--strict-mcp-config",
    "--allowedTools", allowed.join(","),
    "--tools", "",
    "--output-format", "json",
    "--permission-mode", "dontAsk",
    "--setting-sources", "project",
    "--model", model,
    "--max-budget-usd", "1",
    "--no-session-persistence",
  ];
}

export function parseClaudeOutput(stdout: string): ClaudeOutcome {
  let json;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new Error(`claude output was not JSON: ${stdout.slice(0, 200)}`);
  }
  const prefix = `mcp__${SERVER_NAME}__`;
  return {
    result: String(json.result ?? ""),
    isError: json.is_error === true,
    denied: (json.permission_denials ?? []).map((d: { tool_name: string }) => d.tool_name.replace(prefix, "")),
    costUsd: Number(json.total_cost_usd ?? 0),
  };
}

export function summarise(results: { name: string; failures: string[] }[]): { text: string; failed: boolean } {
  const lines = results.flatMap((r) =>
    r.failures.length === 0 ? [`PASS ${r.name}`] : [`FAIL ${r.name}`, ...r.failures.map((f) => `  - ${f}`)],
  );
  const passed = results.filter((r) => r.failures.length === 0).length;
  lines.push(`${passed} of ${results.length} passed`);
  return { text: lines.join("\n"), failed: passed < results.length };
}
