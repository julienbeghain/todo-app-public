import { describe, expect, test } from "vitest";
import { connectAgent } from "./agent";

type Todo = { id: string; title: string; labels?: string[] };
const titles = (todos: Todo[]) => todos.map((t) => t.title).sort();
const names = (labels: { name: string; open: number }[]) => labels.map((l) => l.name).sort();

describe("saving Todos with Labels", () => {
  test("a new Label is created on first use and list_labels shows it", async () => {
    const agent = await connectAgent();
    expect((await agent.call("list_labels", {})).data.labels).toEqual([]);

    const saved = await agent.call("save_todos", {
      reason: "The owner has an errand",
      todos: [{ title: "Pay the council tax", labels: ["Life"] }],
    });

    expect(saved.data.todos[0].labels).toEqual(["Life"]);
    expect((await agent.call("list_labels", {})).data.labels).toEqual([{ name: "Life", open: 1 }]);
  });

  test("saving 'work' when 'Work' exists reuses 'Work' and creates no new Label", async () => {
    const agent = await connectAgent();
    await agent.call("save_todos", { reason: "r", todos: [{ title: "Send report", labels: ["Work"] }] });

    const saved = await agent.call("save_todos", {
      reason: "r",
      todos: [{ title: "Book room", labels: [" work "] }, { title: "Plan sprint", labels: ["WORK", "work"] }],
    });

    expect(saved.data.todos.map((t: Todo) => t.labels)).toEqual([["Work"], ["Work"]]);
    expect((await agent.call("list_labels", {})).data.labels).toEqual([{ name: "Work", open: 3 }]);
  });

  test("an update without labels leaves them, and an update with labels replaces them", async () => {
    const agent = await connectAgent();
    const [todo] = (await agent.call("save_todos", { reason: "r", todos: [{ title: "A", labels: ["Life", "Home"] }] })).data.todos;

    const renamed = await agent.call("save_todos", { reason: "r", todos: [{ id: todo.id, title: "B" }] });
    expect(renamed.data.todos[0].labels).toEqual(["Life", "Home"]);

    const relabelled = await agent.call("save_todos", { reason: "r", todos: [{ id: todo.id, labels: ["Work"] }] });
    expect(relabelled.data.todos[0].labels).toEqual(["Work"]);
  });

  test("an empty Label name refuses the whole batch", async () => {
    const agent = await connectAgent();
    const saved = await agent.call("save_todos", {
      reason: "r",
      todos: [{ title: "A", labels: ["Life"] }, { title: "B", labels: ["  "] }],
    });
    expect(saved.isError).toBe(true);
    expect((await agent.call("list_labels", {})).data.labels).toEqual([]);
  });
});

describe("finding Todos by Label", () => {
  test("labels returns only Todos that carry those Labels, matched case-insensitively", async () => {
    const agent = await connectAgent();
    await agent.call("save_todos", {
      reason: "r",
      todos: [
        { title: "Tax", labels: ["Life"] },
        { title: "Report", labels: ["Work"] },
        { title: "Gift", labels: ["Life", "Belgium"] },
        { title: "Bare" },
      ],
    });

    const life = await agent.call("find_todos", { labels: ["life"] });
    expect(titles(life.data.todos)).toEqual(["Gift", "Tax"]);

    const both = await agent.call("find_todos", { labels: ["LIFE", "belgium"] });
    expect(titles(both.data.todos)).toEqual(["Gift"]);

    expect((await agent.call("find_todos", { labels: ["Nothing"] })).data.todos).toEqual([]);
  });
});

describe("list_labels", () => {
  test("counts only open Todos, and keeps a Label whose Todos are all closed", async () => {
    const agent = await connectAgent();
    const saved = await agent.call("save_todos", {
      reason: "r",
      todos: [
        { title: "A", labels: ["Life"] },
        { title: "B", labels: ["Life"] },
        { title: "C", labels: ["Work"] },
      ],
    });
    const [a, , c] = saved.data.todos;
    await agent.call("save_todos", { reason: "r", todos: [{ id: a.id, status: "done" }, { id: c.id, status: "dropped" }] });

    const { labels } = (await agent.call("list_labels", {})).data;
    expect(names(labels)).toEqual(["Life", "Work"]);
    expect(labels).toContainEqual({ name: "Life", open: 1 });
    expect(labels).toContainEqual({ name: "Work", open: 0 });
  });

  test("a deleted Todo no longer counts", async () => {
    const agent = await connectAgent();
    const [todo] = (await agent.call("save_todos", { reason: "r", todos: [{ title: "A", labels: ["Life"] }] })).data.todos;
    await agent.call("delete_todos", { reason: "mistake", ids: [todo.id] });
    expect((await agent.call("list_labels", {})).data.labels).toEqual([{ name: "Life", open: 0 }]);
  });

  test("the call is recorded in the Trace", async () => {
    const agent = await connectAgent();
    await agent.call("list_labels", {});
    await agent.call("save_todos", { reason: "r", todos: [{ title: "A" }] });
    const [entry] = (await agent.call("find_activity", {})).data.activity;
    expect(entry.trace.calls.map((c: { tool: string }) => c.tool)).toEqual(["list_labels", "save_todos"]);
  });
});

describe("Activity for Label changes", () => {
  test("changing Labels writes an entry with the Labels before and after", async () => {
    const agent = await connectAgent();
    const [todo] = (await agent.call("save_todos", { reason: "r", todos: [{ title: "A", labels: ["Life", "Work"] }] })).data.todos;

    await agent.call("save_todos", { reason: "Belongs to work", todos: [{ id: todo.id, labels: ["work"] }] });

    const [entry] = (await agent.call("find_activity", { todo_id: todo.id })).data.activity;
    expect(entry).toMatchObject({
      kind: "updated",
      reason: "Belongs to work",
      before: { labels: ["Life", "Work"] },
      after: { labels: ["Work"] },
    });
  });
});

describe("server instructions", () => {
  test("define Label as a fact", async () => {
    const agent = await connectAgent();
    expect(agent.client.getInstructions()).toMatch(/A Label is a free-form tag/);
  });
});

describe("Labels in another order", () => {
  test("the same Labels in another order and case are no change: no Activity entry", async () => {
    const agent = await connectAgent();
    const [todo] = (await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym", labels: ["Life", "Health"] }] })).data.todos;

    const saved = await agent.call("save_todos", { reason: "Relabel", todos: [{ id: todo.id, labels: ["health", "Life"] }] });

    expect(saved.data.todos).toEqual([todo]);
    expect((await agent.call("find_activity", {})).data.activity).toHaveLength(1);
  });
});
