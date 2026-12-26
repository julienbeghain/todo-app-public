import { describe, expect, test } from "vitest";
import { connectAgent } from "./agent";

async function withTodos(...titles: string[]) {
  const agent = await connectAgent();
  const saved = await agent.call("save_todos", {
    reason: "Seed",
    todos: titles.map((title) => ({ title })),
  });
  const ids: string[] = saved.data.todos.map((t: { id: string }) => t.id);
  return { agent, ids };
}

describe("deleting Todos", () => {
  test("deleted Todos are gone from find_todos and the others stay", async () => {
    const { agent, ids } = await withTodos("Duplicate", "Mistake", "Keep");

    const result = await agent.call("delete_todos", { reason: "Duplicate and mistake", ids: [ids[0], ids[1]] });

    expect(result.isError).toBe(false);
    const found = await agent.call("find_todos", {});
    expect(found.data.todos.map((t: { title: string }) => t.title)).toEqual(["Keep"]);
    expect((await agent.call("find_todos", { ids: [ids[0]] })).data.todos).toEqual([]);
  });

  test.each([
    ["missing", {}],
    ["empty", { reason: "" }],
    ["blank", { reason: "  " }],
  ])("a %s Reason is refused and nothing is deleted", async (_, reason) => {
    const { agent, ids } = await withTodos("Keep");

    const result = await agent.call("delete_todos", { ...reason, ids });

    expect(result.isError).toBe(true);
    expect(result.data.error.code).toBe("REASON_REQUIRED");
    expect((await agent.call("find_todos", {})).data.todos).toHaveLength(1);
    expect((await agent.call("find_activity", { timezone: "UTC" })).data.activity.map((e: { kind: string }) => e.kind)).toEqual(["created"]);
  });

  test("an unknown id refuses the whole call and deletes nothing", async () => {
    const { agent, ids } = await withTodos("Keep", "Also keep");

    const result = await agent.call("delete_todos", { reason: "Cleanup", ids: [ids[0], "not-a-real-id"] });

    expect(result.isError).toBe(true);
    expect(result.data.error.code).toBe("UNKNOWN_TODO");
    expect(result.data.error.id).toBe("not-a-real-id");
    expect((await agent.call("find_todos", {})).data.todos).toHaveLength(2);
  });

  test("an id already deleted counts as unknown", async () => {
    const { agent, ids } = await withTodos("Gone", "Keep");
    await agent.call("delete_todos", { reason: "Mistake", ids: [ids[0]] });

    const result = await agent.call("delete_todos", { reason: "Again", ids });

    expect(result.isError).toBe(true);
    expect(result.data.error.code).toBe("UNKNOWN_TODO");
    expect((await agent.call("find_todos", {})).data.todos).toHaveLength(1);
  });

  test("an empty ids list is refused", async () => {
    const { agent } = await withTodos("Keep");
    const result = await agent.call("delete_todos", { reason: "Cleanup", ids: [] });
    expect(result.isError).toBe(true);
  });

  test("each deleted Todo has one deleted Activity entry with its last value and the Reason", async () => {
    const { agent, ids } = await withTodos("Duplicate", "Mistake");

    await agent.call("delete_todos", { reason: "Duplicate and mistake", ids });

    const activity = (await agent.call("find_activity", { timezone: "UTC" })).data.activity;
    const deleted = activity.filter((e: { kind: string }) => e.kind === "deleted");
    expect(deleted).toHaveLength(2);
    for (const [i, title] of ["Duplicate", "Mistake"].entries()) {
      const entry = deleted.find((e: { todo_id: string }) => e.todo_id === ids[i]);
      expect(entry.actor).toBe("agent");
      expect(entry.reason).toBe("Duplicate and mistake");
      expect(entry.before).toEqual({ id: ids[i], title, status: "open" });
      expect(entry.trace.calls.map((c: { tool: string }) => c.tool)).toContain("delete_todos");
    }
    // The Todo's history survives its deletion.
    const history = (await agent.call("find_activity", { timezone: "UTC", todo_id: ids[0] })).data.activity;
    expect(history.map((e: { kind: string }) => e.kind)).toEqual(["deleted", "created"]);
  });

  test("the tool is marked destructive and requires owner interaction", async () => {
    const { agent } = await withTodos("Keep");
    const tools = (await agent.client.listTools()).tools;
    const del = tools.find((t) => t.name === "delete_todos")!;
    expect(del.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(del._meta).toMatchObject({ "anthropic/requiresUserInteraction": true });
  });
});
