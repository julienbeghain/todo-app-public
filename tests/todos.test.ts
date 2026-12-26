import { describe, expect, test } from "vitest";
import { connectAgent } from "./agent";

type Todo = { id: string; title: string; notes?: string; source?: string };
const titles = (todos: Todo[]) => todos.map((t) => t.title);

describe("saving Todos", () => {
  test("a batch of Todos is saved in one call and found again as saved", async () => {
    const agent = await connectAgent();

    const saved = await agent.call("save_todos", {
      reason: "The owner listed three errands",
      todos: [
        { title: "Pay the council tax", notes: "Before Friday" },
        { title: "Book the Brussels train" },
        { title: "Buy a gift for Mum" },
      ],
    });

    expect(saved.isError).toBe(false);
    expect(titles(saved.data.todos)).toEqual([
      "Pay the council tax",
      "Book the Brussels train",
      "Buy a gift for Mum",
    ]);

    const found = await agent.call("find_todos", {});
    expect(found.data.todos).toEqual(saved.data.todos);
  });

  test("a batch with one invalid entry creates nothing", async () => {
    const agent = await connectAgent();

    const saved = await agent.call("save_todos", {
      reason: "The owner listed two errands",
      todos: [{ title: "Pay the council tax" }, { title: "   " }],
    });

    expect(saved.isError).toBe(true);
    expect(saved.data.error.code).toBe("INVALID_TODO");
    expect((await agent.call("find_todos", {})).data.todos).toEqual([]);
  });

  test.each([
    ["missing", {}],
    ["empty", { reason: "" }],
    ["blank", { reason: "  " }],
  ])("a call with a %s Reason is refused and nothing changes", async (_, reason) => {
    const agent = await connectAgent();

    const saved = await agent.call("save_todos", { ...reason, todos: [{ title: "Pay the council tax" }] });

    expect(saved.isError).toBe(true);
    expect(saved.data.error.code).toBe("REASON_REQUIRED");
    expect((await agent.call("find_todos", {})).data.todos).toEqual([]);
  });

  test("each Todo keeps its Source when one is given", async () => {
    const agent = await connectAgent();

    await agent.call("save_todos", {
      reason: "The owner forwarded an email",
      todos: [
        { title: "Renew passport", source: "email from the passport office" },
        { title: "Water the plants" },
      ],
    });

    const found = (await agent.call("find_todos", {})).data.todos as Todo[];
    expect(found.find((t) => t.title === "Renew passport")?.source).toBe("email from the passport office");
    expect(found.find((t) => t.title === "Water the plants")?.source).toBeUndefined();
  });
});

describe("finding Todos", () => {
  async function agentWithTodos() {
    const agent = await connectAgent();
    const saved = await agent.call("save_todos", {
      reason: "Seed",
      todos: [
        { title: "Pay the council tax", notes: "Online, before Friday" },
        { title: "Book the Brussels train", notes: "Eurostar from London" },
        { title: "Buy a gift for Mum" },
      ],
    });
    return { agent, saved: saved.data.todos as Todo[] };
  }

  test("finds Todos by words in the title", async () => {
    const { agent } = await agentWithTodos();
    const found = await agent.call("find_todos", { text: "council TAX" });
    expect(titles(found.data.todos)).toEqual(["Pay the council tax"]);
  });

  test("finds Todos by words in the notes", async () => {
    const { agent } = await agentWithTodos();
    const found = await agent.call("find_todos", { text: "eurostar" });
    expect(titles(found.data.todos)).toEqual(["Book the Brussels train"]);
  });

  test("finds nothing when no Todo has all the words", async () => {
    const { agent } = await agentWithTodos();
    const found = await agent.call("find_todos", { text: "council train" });
    expect(found.data.todos).toEqual([]);
  });

  test("finds Todos by id", async () => {
    const { agent, saved } = await agentWithTodos();
    const found = await agent.call("find_todos", { ids: [saved[2].id, saved[0].id] });
    expect(titles(found.data.todos).sort()).toEqual(["Buy a gift for Mum", "Pay the council tax"]);
  });

  test("an unknown id finds nothing", async () => {
    const { agent } = await agentWithTodos();
    const found = await agent.call("find_todos", { ids: ["not-an-id"] });
    expect(found.data.todos).toEqual([]);
  });
});

describe("server instructions", () => {
  test("define Todo and Reason as facts, with no procedures", async () => {
    const agent = await connectAgent();
    const instructions = agent.client.getInstructions() ?? "";

    expect(instructions).toMatch(/A Todo is/);
    expect(instructions).toMatch(/A Reason is/);
    expect(instructions).not.toMatch(/\b(first|then|step|always call|you should|must call)\b/i);
  });

  test("say a new Todo is saved only when the owner asks or says yes, in the instructions and in save_todos", async () => {
    const agent = await connectAgent();
    const instructions = agent.client.getInstructions() ?? "";
    const { tools } = await agent.client.listTools();
    const saveTodos = tools.find((t) => t.name === "save_todos")?.description ?? "";

    expect(instructions).toMatch(/A new Todo or Recurrence is saved only when the owner asks for it, or says yes/);
    expect(saveTodos).toMatch(/Creates only what the owner asked to save or said yes to/);
    // A client can cut a long text at its end, so the rule sits near the start of both.
    expect(instructions.indexOf("stays unsaved until the owner says yes")).toBeLessThan(1000);
    expect(saveTodos.indexOf("is offered, not saved")).toBeLessThan(1000);
  });

  test("the tools are listed", async () => {
    const agent = await connectAgent();
    const { tools } = await agent.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["delete_todos", "find_activity", "find_todos", "list_labels", "save_todos"]);
  });
});
