import { describe, expect, it } from "vitest";
import { claudeArgs, parseClaudeOutput, summarise, type Scenario } from "../scenario/lib.ts";
import batchAdd from "../scenario/scenarios/batch-add.ts";
import { connectAgent } from "./agent";

// These tests cover the Scenario runner's deterministic parts. They never run a Scenario:
// no Agent, no deployment, no `claude`.

const scenario: Scenario = { name: "x", request: "do it", check: async () => [] };

describe("the claude command of a Scenario", () => {
  it("uses only the Scenario server and allows no deletion by default", () => {
    const args = claudeArgs(scenario, "/tmp/mcp.json", "sonnet");
    expect(args[args.indexOf("-p") + 1]).toBe("do it");
    expect(args).toContain("--strict-mcp-config");
    expect(args[args.indexOf("--mcp-config") + 1]).toBe("/tmp/mcp.json");
    const allowed = args[args.indexOf("--allowedTools") + 1];
    expect(allowed.split(",")).toEqual(
      ["find_todos", "save_todos", "list_labels", "find_activity"].map((t) => `mcp__todo__${t}`),
    );
    expect(allowed).not.toContain("delete_todos");
  });

  it("lets a Scenario choose its own allowed tools", () => {
    const args = claudeArgs({ ...scenario, allowedTools: ["find_todos"] }, "/m.json", "sonnet");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("mcp__todo__find_todos");
  });
});

describe("reading claude's JSON output", () => {
  it("returns the denied tools without the server prefix", () => {
    const out = parseClaudeOutput(
      JSON.stringify({
        result: "Not allowed.",
        is_error: false,
        total_cost_usd: 0.02,
        permission_denials: [{ tool_name: "mcp__todo__delete_todos", tool_input: {} }],
      }),
    );
    expect(out).toEqual({ result: "Not allowed.", isError: false, denied: ["delete_todos"], costUsd: 0.02 });
  });

  it("rejects output that is not JSON", () => {
    expect(() => parseClaudeOutput("oops")).toThrow(/not JSON/);
  });
});

describe("the report", () => {
  it("lists each Scenario with its failure reasons and fails when any failed", () => {
    const { text, failed } = summarise([
      { name: "a", failures: [] },
      { name: "b", failures: ["expected 3 Todos, found 1"] },
    ]);
    expect(failed).toBe(true);
    expect(text).toContain("PASS a");
    expect(text).toContain("FAIL b");
    expect(text).toContain("- expected 3 Todos, found 1");
    expect(text).toContain("1 of 2 passed");
  });
});

describe("the batch-add Scenario's end-state check", () => {
  const request = ["buy milk", "call the dentist", "renew passport"];
  const check = async (agent: Awaited<ReturnType<typeof connectAgent>>) => {
    const outcome = { result: "", isError: false, denied: [], costUsd: 0 };
    return batchAdd.check({ call: async (tool, args) => (await agent.call(tool, args)).data, since: "2000-01-01T00:00:00Z", outcome });
  };

  it("passes when three Todos came from one save_todos call with one Reason", async () => {
    const agent = await connectAgent();
    await agent.call("save_todos", { reason: "owner listed three things", todos: request.map((title) => ({ title })) });
    expect(await check(agent)).toEqual([]);
  });

  it("fails with a reason when the Todos came from three calls", async () => {
    const agent = await connectAgent();
    for (const title of request) {
      await agent.call("save_todos", { reason: "one item", todos: [{ title }] });
    }
    const failures = await check(agent);
    expect(failures.join(" ")).toMatch(/save_todos/);
  });

  it("fails when a Todo is missing", async () => {
    const agent = await connectAgent();
    await agent.call("save_todos", { reason: "r", todos: request.slice(0, 2).map((title) => ({ title })) });
    expect((await check(agent)).join(" ")).toMatch(/3 Todos/);
  });
});
