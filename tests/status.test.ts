/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, test } from "vitest";
import { connectAgent } from "./agent";

async function agentWithTodo() {
  const agent = await connectAgent();
  const saved = await agent.call("save_todos", {
    reason: "The owner asked for a reminder",
    todos: [{ title: "Pay the council tax", notes: "Before Friday", source: "chat" }],
  });
  return { agent, todo: saved.data.todos[0] as { id: string; title: string; status: string } };
}

describe("Status and partial updates", () => {
  test("a new Todo is open", async () => {
    const { todo } = await agentWithTodo();
    expect(todo.status).toBe("open");
  });

  test("an update that carries only status changes the Status and leaves every other field as it was", async () => {
    const { agent, todo } = await agentWithTodo();

    const updated = await agent.call("save_todos", {
      reason: "The owner paid it",
      todos: [{ id: todo.id, status: "done" }],
    });

    expect(updated.isError).toBe(false);
    expect(updated.data.todos).toEqual([{ ...todo, status: "done" }]);
    expect((await agent.call("find_todos", { status: "done" })).data.todos).toEqual(updated.data.todos);
  });

  test("an update can change title and notes without touching the Status", async () => {
    const { agent, todo } = await agentWithTodo();

    const updated = await agent.call("save_todos", {
      reason: "The owner renamed it",
      todos: [{ id: todo.id, title: "Pay the water bill" }],
    });

    expect(updated.data.todos).toEqual([{ ...todo, title: "Pay the water bill" }]);
  });

  test("an update to an unknown id is refused and nothing in the batch changes", async () => {
    const { agent, todo } = await agentWithTodo();
    const other = (await agent.call("save_todos", { reason: "Second", todos: [{ title: "Second Todo" }] })).data.todos[0];
    const unknown = other.id.slice(0, -1) + (other.id.endsWith("a") ? "b" : "a");

    const refused = await agent.call("save_todos", {
      reason: "Close both",
      todos: [{ id: todo.id, status: "done" }, { id: unknown, status: "done" }, { title: "New one" }],
    });

    expect(refused.isError).toBe(true);
    expect(refused.data.error.code).toBe("UNKNOWN_TODO");
    const found = (await agent.call("find_todos", { status: "open" })).data.todos;
    expect(found.map((t: any) => t.title).sort()).toEqual(["Pay the council tax", "Second Todo"]);
    expect((await agent.call("find_todos", { status: "done" })).data.todos).toEqual([]);
    expect((await agent.call("find_activity", { timezone: "UTC" })).data.activity).toHaveLength(2);
  });

  test("a blank title in an update is refused and nothing changes", async () => {
    const { agent, todo } = await agentWithTodo();
    const refused = await agent.call("save_todos", { reason: "Rename", todos: [{ id: todo.id, title: " " }] });
    expect(refused.isError).toBe(true);
    expect((await agent.call("find_todos", {})).data.todos).toEqual([todo]);
  });

  test("a new Todo needs a title", async () => {
    const agent = await connectAgent();
    const refused = await agent.call("save_todos", { reason: "No title", todos: [{ notes: "only notes" }] });
    expect(refused.isError).toBe(true);
    expect(refused.data.error.code).toBe("INVALID_TODO");
  });

  test("find_todos with no status returns only open Todos", async () => {
    const { agent, todo } = await agentWithTodo();
    await agent.call("save_todos", {
      reason: "Add two more",
      todos: [{ title: "Gym" }, { title: "Dentist" }],
    });
    const all = (await agent.call("find_todos", { status: "open" })).data.todos;
    await agent.call("save_todos", {
      reason: "Finished and dropped",
      todos: [{ id: todo.id, status: "done" }, { id: all.find((t: any) => t.title === "Gym").id, status: "dropped" }],
    });

    const open = (await agent.call("find_todos", {})).data.todos;
    expect(open.map((t: any) => t.title)).toEqual(["Dentist"]);
  });

  test.each(["done", "dropped"])("find_todos with status %s returns those Todos", async (status) => {
    const { agent, todo } = await agentWithTodo();
    const gym = (await agent.call("save_todos", { reason: "Gym", todos: [{ title: "Gym" }] })).data.todos[0];
    await agent.call("save_todos", {
      reason: "Close them",
      todos: [{ id: todo.id, status: "done" }, { id: gym.id, status: "dropped" }],
    });

    const found = (await agent.call("find_todos", { status })).data.todos;
    expect(found.map((t: any) => t.title)).toEqual([status === "done" ? "Pay the council tax" : "Gym"]);
    expect(found[0].status).toBe(status);
  });

  test("find_todos by ids still finds a Todo whatever its Status when the Status is asked for", async () => {
    const { agent, todo } = await agentWithTodo();
    await agent.call("save_todos", { reason: "Done", todos: [{ id: todo.id, status: "done" }] });
    expect((await agent.call("find_todos", { ids: [todo.id] })).data.todos).toEqual([]);
    expect((await agent.call("find_todos", { ids: [todo.id], status: "done" })).data.todos).toHaveLength(1);
  });

  test("each update writes one Activity entry, kind updated, with the value before and after", async () => {
    const { agent, todo } = await agentWithTodo();
    const updated = await agent.call("save_todos", {
      reason: "The owner paid it",
      todos: [{ id: todo.id, status: "done" }],
    });

    const entries = (await agent.call("find_activity", { timezone: "UTC", todo_id: todo.id })).data.activity;

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      actor: "agent",
      kind: "updated",
      reason: "The owner paid it",
      before: todo,
      after: updated.data.todos[0],
    });
    expect(entries[0].before.status).toBe("open");
    expect(entries[0].after.status).toBe("done");
    expect(entries[0].trace.calls.map((c: any) => c.tool)).toContain("save_todos");
    expect(entries[1].kind).toBe("created");
  });
});

describe("server instructions on Status", () => {
  test("they define Status, Done and Dropped as facts", async () => {
    const agent = await connectAgent();
    const instructions = agent.client.getInstructions() ?? "";
    expect(instructions).toMatch(/Status is/);
    expect(instructions).toMatch(/Done is/);
    expect(instructions).toMatch(/Dropped is/);
    expect(instructions).not.toMatch(/\b(first|then|step|always call|you should|must call)\b/i);
  });
});
