/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, test } from "vitest";
import { connectAgent } from "./agent";

async function agentWithTodo() {
  const agent = await connectAgent();
  const saved = await agent.call("save_todos", {
    reason: "The owner asked for a reminder",
    todos: [{ title: "Send the invoice", notes: "To Acme", source: "email", due: { date: "2026-12-04", time: "17:00", kind: "zoned", zone: "Europe/London" } }],
  });
  return { agent, todo: saved.data.todos[0] };
}

describe("Clearing a Todo's optional fields", () => {
  test("null for notes removes the notes and leaves every other field as it was", async () => {
    const { agent, todo } = await agentWithTodo();

    const updated = await agent.call("save_todos", { reason: "The owner dropped the note", todos: [{ id: todo.id, notes: null }] });

    expect(updated.isError).toBe(false);
    const rest = { ...todo };
    delete rest.notes;
    expect(updated.data.todos).toEqual([rest]);
    expect((await agent.call("find_todos", {})).data.todos).toEqual([rest]);
  });

  test("the Activity entry shows the cleared field before and not after, with the Reason", async () => {
    const { agent, todo } = await agentWithTodo();

    await agent.call("save_todos", { reason: "No deadline after all", todos: [{ id: todo.id, due: null }] });

    const [latest] = (await agent.call("find_activity", { todo_id: todo.id })).data.activity;
    expect(latest.kind).toBe("updated");
    expect(latest.reason).toBe("No deadline after all");
    expect(latest.before.due).toEqual(todo.due);
    expect(latest.after).not.toHaveProperty("due");
    expect(latest.trace.calls.map((c: any) => c.tool)).toContain("save_todos");
  });

  test("a cleared due date takes the Todo out of due ranges and out of overdue", async () => {
    const { agent, todo } = await agentWithTodo();
    expect((await agent.call("find_todos", { due: { from: "2026-12-01", to: "2026-12-31" } })).data.todos).toHaveLength(1);

    await agent.call("save_todos", { reason: "No deadline after all", todos: [{ id: todo.id, due: null }] });

    expect((await agent.call("find_todos", { due: { from: "2026-12-01", to: "2026-12-31" } })).data.todos).toEqual([]);
    expect((await agent.call("find_todos", { due: "overdue" })).data.todos).toEqual([]);
    expect((await agent.call("find_todos", {})).data.todos[0]).not.toHaveProperty("due");
  });

  test("null for source removes the Source", async () => {
    const { agent, todo } = await agentWithTodo();
    const updated = await agent.call("save_todos", { reason: "Wrong Source", todos: [{ id: todo.id, source: null }] });
    expect(updated.data.todos[0]).not.toHaveProperty("source");
    expect(updated.data.todos[0].notes).toBe("To Acme");
  });

  test("an empty labels list clears the Labels", async () => {
    const agent = await connectAgent();
    const [todo] = (await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym", labels: ["Life"] }] })).data.todos;
    const updated = await agent.call("save_todos", { reason: "Not a Life thing", todos: [{ id: todo.id, labels: [] }] });
    expect(updated.data.todos[0].labels).toEqual([]);
  });

  test.each(["title", "status"])("null for %s is refused and nothing in the batch is written", async (field) => {
    const { agent, todo } = await agentWithTodo();

    const refused = await agent.call("save_todos", {
      reason: "Clear it",
      todos: [{ id: todo.id, notes: null }, { id: todo.id, [field]: null }],
    });

    expect(refused.isError).toBe(true);
    expect(refused.data.error.code).toBe("INVALID_TODO");
    expect(refused.data.error.index).toBe(1);
    expect((await agent.call("find_todos", {})).data.todos).toEqual([todo]);
    expect((await agent.call("find_activity", {})).data.activity).toHaveLength(1);
  });

  test("null for an optional field on a new Todo is the same as leaving it out", async () => {
    const agent = await connectAgent();
    const saved = await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym", notes: null, source: null, due: null }] });
    expect(saved.isError).toBe(false);
    expect(saved.data.todos).toEqual([{ id: saved.data.todos[0].id, title: "Gym", status: "open" }]);
  });

  test("clearing a field that is already empty is no change: no Activity entry", async () => {
    const agent = await connectAgent();
    const [todo] = (await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] })).data.todos;

    const updated = await agent.call("save_todos", { reason: "Clear", todos: [{ id: todo.id, notes: null, due: null }] });

    expect(updated.data.todos).toEqual([todo]);
    expect((await agent.call("find_activity", {})).data.activity).toHaveLength(1);
  });

  test("an empty labels list on a Todo with no Labels is no change: no Activity entry", async () => {
    const agent = await connectAgent();
    const [todo] = (await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] })).data.todos;

    await agent.call("save_todos", { reason: "Clear", todos: [{ id: todo.id, labels: [] }] });

    expect((await agent.call("find_activity", {})).data.activity).toHaveLength(1);
  });
});
