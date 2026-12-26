/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, test, vi } from "vitest";
import { connectAgent } from "./agent";
import { createTestBackend } from "./convex-test-backend";
import type { BackendPort } from "../src/todo-tools";
import { getFunctionName } from "convex/server";
import { api } from "../convex/_generated/api";

afterEach(() => vi.useRealTimers());

type Entry = {
  todo_id: string;
  actor: string;
  kind: string;
  before?: unknown;
  after?: { id: string; title: string };
  reason: string;
  at: string;
  trace: {
    id: string;
    session_id: string;
    started_at: string;
    calls: { tool: string; input: Record<string, any>; result?: unknown; error?: unknown }[];
    calls_left_out: number;
  };
};

describe("Activity for created Todos", () => {
  test("each created Todo has one entry: actor Agent, kind created, the value after and the Reason", async () => {
    const agent = await connectAgent();
    const saved = await agent.call("save_todos", {
      reason: "The owner listed two errands",
      todos: [{ title: "Pay the council tax" }, { title: "Book the Brussels train" }],
    });

    const activity = await agent.call("find_activity", { timezone: "Europe/London" });

    const entries = activity.data.activity as Entry[];
    expect(entries).toHaveLength(2);
    for (const todo of saved.data.todos) {
      const entry = entries.find((e) => e.todo_id === todo.id)!;
      expect(entry).toMatchObject({
        actor: "agent",
        kind: "created",
        after: todo,
        reason: "The owner listed two errands",
      });
      expect(entry.before).toBeUndefined();
    }
  });
});

describe("Activity and refused batches", () => {
  test("a batch rolled back for one invalid entry leaves no Activity, but its call is in the Trace", async () => {
    const agent = await connectAgent();
    await agent.call("save_todos", { reason: "Bad batch", todos: [{ title: "Fine" }, { title: " " }] });
    expect((await agent.call("find_activity", { timezone: "UTC" })).data.activity).toEqual([]);

    await agent.call("save_todos", { reason: "Good batch", todos: [{ title: "Fine" }] });
    const [entry] = (await agent.call("find_activity", { timezone: "UTC" })).data.activity as Entry[];
    expect(entry.trace.calls[0]).toMatchObject({ error: { error: { code: "INVALID_TODO" } } });
  });
});

describe("Traces", () => {
  test("an entry links to the Trace of the Claude client that made the change, with that call in it", async () => {
    const agent = await connectAgent({ clientId: "client-a" });
    await agent.call("save_todos", { reason: "Errand", todos: [{ title: "Pay the council tax" }] });

    const [entry] = (await agent.call("find_activity", { timezone: "UTC" })).data.activity as Entry[];

    expect(entry.trace.session_id).toBe("client-a");
    expect(entry.trace.calls).toHaveLength(1);
    expect(entry.trace.calls[0]).toMatchObject({
      tool: "save_todos",
      input: { reason: "Errand", todos: [{ title: "Pay the council tax" }] },
      result: { todos: [{ title: "Pay the council tax" }] },
    });
  });

  test("a find_todos call is kept in its client's Trace with its input and result", async () => {
    const agent = await connectAgent();
    const found = await agent.call("find_todos", { text: "council" });
    await agent.call("save_todos", { reason: "Errand", todos: [{ title: "Pay the council tax" }] });

    const [entry] = (await agent.call("find_activity", { timezone: "UTC" })).data.activity as Entry[];

    expect(entry.trace.calls.map((c) => c.tool)).toEqual(["find_todos", "save_todos"]);
    expect(entry.trace.calls[0]).toMatchObject({ input: { text: "council" }, result: found.data });
  });

  test("a refused call is kept in the Trace with its error and creates no Activity", async () => {
    const agent = await connectAgent();
    const refused = await agent.call("save_todos", { reason: " ", todos: [{ title: "Pay the council tax" }] });
    expect(refused.isError).toBe(true);
    expect((await agent.call("find_activity", { timezone: "UTC" })).data.activity).toEqual([]);

    await agent.call("save_todos", { reason: "Errand", todos: [{ title: "Pay the council tax" }] });
    const [entry] = (await agent.call("find_activity", { timezone: "UTC" })).data.activity as Entry[];

    expect(entry.trace.calls[0]).toMatchObject({
      tool: "save_todos",
      input: { reason: " " },
      error: { error: { code: "REASON_REQUIRED" } },
    });
    expect(entry.trace.calls[0].result).toBeUndefined();
  });

  test("two Claude clients produce two separate Traces", async () => {
    const first = await connectAgent({ clientId: "client-a" });
    const second = await connectAgent({ backend: first.backend, clientId: "client-b" });
    await first.call("save_todos", { reason: "From A", todos: [{ title: "One" }] });
    await second.call("save_todos", { reason: "From B", todos: [{ title: "Two" }] });

    const entries = (await first.call("find_activity", { timezone: "UTC" })).data.activity as Entry[];

    const byReason = Object.fromEntries(entries.map((e) => [e.reason, e.trace]));
    expect(byReason["From A"].session_id).toBe("client-a");
    expect(byReason["From B"].session_id).toBe("client-b");
    expect(byReason["From A"].id).not.toBe(byReason["From B"].id);
    expect(byReason["From A"].calls.map((c) => c.input.reason)).toEqual(["From A"]);
    expect(byReason["From B"].calls.map((c) => c.input.reason)).toEqual(["From B"]);
  });
});

describe("Traces worked out per Claude client", () => {
  const MINUTE = 60_000;
  const START = Date.parse("2026-07-01T09:00:00Z");
  /** Sets the clock to this many minutes after START. */
  const at = (minutes: number) => vi.setSystemTime(START + minutes * MINUTE);

  test("one client's calls with no gap over 30 minutes form one Trace, even over a longer span", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const agent = await connectAgent();
    at(0);
    await agent.call("find_todos", { text: "gym" });
    at(25);
    await agent.call("save_todos", { reason: "First", todos: [{ title: "Gym" }] });
    at(55); // exactly 30 minutes after the last call: still the same Trace
    await agent.call("save_todos", { reason: "Second", todos: [{ title: "Swim" }] });

    const [second, first] = (await agent.call("find_activity", {})).data.activity as Entry[];

    expect(second.trace.calls.map((c) => c.tool)).toEqual(["find_todos", "save_todos", "save_todos"]);
    expect(second.trace.id).toBe(first.trace.id);
    expect(second.trace).toMatchObject({ session_id: "test-client", started_at: "2026-07-01T09:00:00+00:00", calls_left_out: 0 });
  });

  test("a gap over 30 minutes starts a new Trace, whose id and start are its first call's", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const agent = await connectAgent();
    at(0);
    await agent.call("save_todos", { reason: "Morning", todos: [{ title: "Gym" }] });
    vi.setSystemTime(START + 30 * MINUTE + 1);
    await agent.call("find_todos", { text: "swim" });
    at(40);
    await agent.call("save_todos", { reason: "Later", todos: [{ title: "Swim" }] });

    const [later, morning] = (await agent.call("find_activity", {})).data.activity as Entry[];

    expect(morning.trace.calls.map((c) => c.input.reason)).toEqual(["Morning"]);
    expect(later.trace.calls.map((c) => c.tool)).toEqual(["find_todos", "save_todos"]);
    expect(later.trace).toMatchObject({ started_at: "2026-07-01T09:30:00+00:00", calls_left_out: 0 });
    expect(later.trace.id).not.toBe(morning.trace.id);
  });

  test("calls_left_out counts the earlier calls of the change's own Trace only", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const agent = await connectAgent();
    at(0);
    for (let i = 0; i < 25; i++) await agent.call("find_todos", { text: `before ${i}` });
    at(60);
    for (let i = 0; i < 22; i++) await agent.call("find_todos", { text: `look ${i}` });
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });

    const [entry] = (await agent.call("find_activity", {})).data.activity;

    expect(entry.trace.calls).toHaveLength(20);
    expect(entry.trace.calls[0].input.text).toBe("look 3");
    expect(entry.trace.calls_left_out).toBe(3);
    expect(entry.trace.started_at).toBe("2026-07-01T10:00:00+00:00");
  });

  test("two clients working at the same time keep separate Traces, each with its own gaps", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const phone = await connectAgent({ clientId: "phone" });
    const desktop = await connectAgent({ backend: phone.backend, clientId: "desktop" });
    at(0);
    await phone.call("find_todos", { text: "phone first" });
    await desktop.call("find_todos", { text: "desktop first" });
    at(20);
    await desktop.call("save_todos", { reason: "From desktop", todos: [{ title: "Two" }] });
    at(40); // the desktop called 20 minutes ago, but the phone's last call was 40 minutes ago
    await phone.call("save_todos", { reason: "From phone", todos: [{ title: "One" }] });

    const entries = (await phone.call("find_activity", {})).data.activity as Entry[];
    const byReason = Object.fromEntries(entries.map((e) => [e.reason, e.trace]));

    expect(byReason["From desktop"].session_id).toBe("desktop");
    expect(byReason["From desktop"].calls.map((c) => c.input.text ?? c.input.reason)).toEqual(["desktop first", "From desktop"]);
    expect(byReason["From phone"].session_id).toBe("phone");
    expect(byReason["From phone"].calls.map((c) => c.input.reason)).toEqual(["From phone"]);
    expect(byReason["From phone"].id).not.toBe(byReason["From desktop"].id);
  });

  test("for every Trace length from 1 to 25, an entry shows its latest calls up to 20 and counts the rest", async () => {
    const agent = await connectAgent();
    const other = await connectAgent({ backend: agent.backend, clientId: "other" });
    const ids: string[] = [];
    for (let i = 1; i <= 25; i++) {
      await other.call("find_todos", { text: `other ${i}` });
      ids.push((await agent.call("save_todos", { reason: `Save ${i}`, todos: [{ title: `Todo ${i}` }] })).data.todos[0].id);
    }

    for (const [index, id] of ids.entries()) {
      const length = index + 1;
      const [entry] = (await agent.call("find_activity", { todo_id: id })).data.activity as Entry[];
      const shown = Math.min(length, 20);
      expect(entry.trace.calls.map((c) => c.input.reason)).toEqual(Array.from({ length: shown }, (_, k) => `Save ${length - shown + k + 1}`));
      expect(entry.trace.calls_left_out).toBe(length - shown);
    }
  });

  test("an entry shows its client's calls up to and including the change, not the calls after it, even in the same millisecond", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const agent = await connectAgent();
    at(0);
    await agent.call("find_todos", { text: "before" });
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });
    await agent.call("find_todos", { text: "after" });

    const [entry] = (await agent.call("find_activity", {})).data.activity as Entry[];

    expect(entry.trace.calls.map((c) => c.tool)).toEqual(["find_todos", "save_todos"]);
  });
});

describe("find_activity", () => {
  async function agentWithHistory() {
    vi.useFakeTimers({ toFake: ["Date"] });
    const agent = await connectAgent();
    vi.setSystemTime(new Date("2026-06-30T23:30:00Z"));
    const first = await agent.call("save_todos", { reason: "First", todos: [{ title: "One" }] });
    vi.setSystemTime(new Date("2026-07-01T10:00:00Z"));
    const second = await agent.call("save_todos", { reason: "Second", todos: [{ title: "Two" }] });
    vi.setSystemTime(new Date("2026-07-02T10:00:00Z"));
    await agent.call("save_todos", { reason: "Third", todos: [{ title: "Three" }] });
    return { agent, firstId: first.data.todos[0].id as string, secondId: second.data.todos[0].id as string };
  }
  const reasons = (r: { data: { activity: Entry[] } }) => r.data.activity.map((e) => e.reason);

  test("returns entries newest first", async () => {
    const { agent } = await agentWithHistory();
    expect(reasons(await agent.call("find_activity", { timezone: "UTC" }))).toEqual(["Third", "Second", "First"]);
  });

  test("filters by todo_id", async () => {
    const { agent, secondId } = await agentWithHistory();
    expect(reasons(await agent.call("find_activity", { timezone: "UTC", todo_id: secondId }))).toEqual(["Second"]);
  });

  test("an unknown todo_id has no Activity", async () => {
    const { agent } = await agentWithHistory();
    expect(reasons(await agent.call("find_activity", { timezone: "UTC", todo_id: "nope" }))).toEqual([]);
  });

  test("filters by since, keeping entries at or after that instant", async () => {
    const { agent } = await agentWithHistory();
    const found = await agent.call("find_activity", { timezone: "UTC", since: "2026-07-01T10:00:00Z" });
    expect(reasons(found)).toEqual(["Third", "Second"]);
  });

  test("combines todo_id and since", async () => {
    const { agent, firstId } = await agentWithHistory();
    const found = await agent.call("find_activity", { timezone: "UTC", todo_id: firstId, since: "2026-07-01T00:00:00Z" });
    expect(reasons(found)).toEqual([]);
  });

  test("respects limit and keeps the newest entries", async () => {
    const { agent } = await agentWithHistory();
    expect(reasons(await agent.call("find_activity", { timezone: "UTC", limit: 2 }))).toEqual(["Third", "Second"]);
  });

  test("shows times in the passed timezone", async () => {
    const { agent } = await agentWithHistory();
    const brussels = await agent.call("find_activity", { timezone: "Europe/Brussels", limit: 3 });
    const at = Object.fromEntries(brussels.data.activity.map((e: Entry) => [e.reason, e.at]));
    expect(at["First"]).toBe("2026-07-01T01:30:00+02:00");
    expect(at["Second"]).toBe("2026-07-01T12:00:00+02:00");
    expect(brussels.data.activity[2].trace.started_at).toBe("2026-07-01T01:30:00+02:00");

    const london = await agent.call("find_activity", { timezone: "Europe/London" });
    expect(london.data.activity.find((e: Entry) => e.reason === "First").at).toBe("2026-07-01T00:30:00+01:00");
    const winter = await agent.call("find_activity", { timezone: "UTC" });
    expect(winter.data.activity.find((e: Entry) => e.reason === "First").at).toBe("2026-06-30T23:30:00+00:00");
  });

  test.each([
    ["a missing timezone", { timezone: undefined }, "INVALID_TIMEZONE"],
    ["an unknown timezone", { timezone: "Mars/Base" }, "INVALID_TIMEZONE"],
    ["a since with no offset", { timezone: "UTC", since: "2026-07-01T10:00:00" }, "INVALID_SINCE"],
    ["a limit above 200", { timezone: "UTC", limit: 201 }, "INVALID_LIMIT"],
  ])("refuses %s", async (_, args, code) => {
    const agent = await connectAgent();
    const found = await agent.call("find_activity", args);
    expect(found.isError).toBe(true);
    expect(found.data.error.code).toBe(code);
  });
});

describe("Activity for unchanged Todos", () => {
  test("saving a Todo with the values it already has writes no Activity entry", async () => {
    const agent = await connectAgent();
    const saved = await agent.call("save_todos", {
      reason: "Create",
      todos: [{ title: "Pay the council tax", notes: "Online", labels: ["Home"] }],
    });
    const id = saved.data.todos[0].id;

    const again = await agent.call("save_todos", {
      reason: "Same again",
      todos: [{ id, title: "Pay the council tax", notes: "Online", labels: ["home"], status: "open" }],
    });

    expect(again.data.todos[0]).toEqual(saved.data.todos[0]);
    const entries = (await agent.call("find_activity", { timezone: "UTC" })).data.activity as Entry[];
    expect(entries.map((e) => e.kind)).toEqual(["created"]);
  });
});

describe("a transient backend error when opening the Trace", () => {
  test("fails that call only: the next call in the session still works", async () => {
    const real = createTestBackend();
    let failures = 1;
    const backend: BackendPort = {
      query: (fn, ...args) => real.query(fn, ...args),
      mutation: (fn, ...args) => {
        if (failures-- > 0) return Promise.reject(new Error("transient"));
        return real.mutation(fn, ...args);
      },
    };
    const agent = await connectAgent({ backend });

    const first = await agent.call("save_todos", { reason: "First", todos: [{ title: "Errand" }] });
    expect(first.isError).toBe(true);

    const second = await agent.call("save_todos", { reason: "Second", todos: [{ title: "Errand" }] });
    expect(second.isError).toBe(false);
  });
});

describe("find_activity in the Trace", () => {
  test("the Trace keeps a find_activity result as the ids it returned, so repeated reads do not grow it", async () => {
    const agent = await connectAgent();
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });
    for (let i = 0; i < 15; i++) await agent.call("find_activity", {});
    await agent.call("save_todos", { reason: "Add another", todos: [{ title: "Swim" }] });

    const last = await agent.call("find_activity", {});

    expect(last.isError).toBe(false);
    const [entry] = last.data.activity;
    const reads = entry.trace.calls.filter((c: { tool: string }) => c.tool === "find_activity");
    expect(reads).toHaveLength(15);
    expect(reads[0].result).toEqual({ activity: [last.data.activity[1].id] });
    expect(JSON.stringify(last.data).length).toBeLessThan(20_000);
  });
});

describe("a call its input schema refuses", () => {
  test("is refused with INVALID_INPUT and still kept in the Trace", async () => {
    const agent = await connectAgent();

    const refused = await agent.call("find_todos", { status: "closed" });
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });

    expect(refused.isError).toBe(true);
    expect(refused.data.error.code).toBe("INVALID_INPUT");
    expect(refused.data.error.message).toContain("status");
    const [entry] = (await agent.call("find_activity", {})).data.activity;
    expect(entry.trace.calls[0]).toMatchObject({ tool: "find_todos", input: { status: "closed" }, error: { error: { code: "INVALID_INPUT" } } });
  });

  test("the Agent still sees the full input schema", async () => {
    const agent = await connectAgent();
    const { tools } = await agent.client.listTools();
    const findTodos = tools.find((t) => t.name === "find_todos")!;
    expect((findTodos.inputSchema.properties as any).status.enum).toEqual(["open", "done", "dropped", "missed"]);
  });
});

describe("Bounded Traces", () => {
  test("an input over 16 KB is kept as its size and a 2 KB preview", async () => {
    const agent = await connectAgent();
    const text = "x".repeat(20_000);

    await agent.call("find_todos", { text });
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });

    const [entry] = (await agent.call("find_activity", {})).data.activity;
    const stored = entry.trace.calls[0].input;
    expect(stored.truncated).toBe(true);
    expect(stored.bytes).toBe(JSON.stringify({ timezone: "UTC", text }).length);
    expect(stored.preview).toBe(JSON.stringify({ timezone: "UTC", text }).slice(0, 2048));
    expect(entry.trace.calls[1].input).toEqual({ timezone: "UTC", reason: "Add", todos: [{ title: "Gym" }] });
  });

  test("sizes count bytes, and a preview never cuts a character in half", async () => {
    const agent = await connectAgent();
    const text = "a" + "é".repeat(9_000); // one byte, then 9,000 two-byte characters, so 2 KB falls mid-character

    await agent.call("find_todos", { text });
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });

    const [entry] = (await agent.call("find_activity", {})).data.activity;
    const { truncated, bytes, preview } = entry.trace.calls[0].input;
    const json = JSON.stringify({ timezone: "UTC", text });
    expect(truncated).toBe(true);
    expect(bytes).toBe(new TextEncoder().encode(json).length);
    expect(new TextEncoder().encode(preview).length).toBeLessThanOrEqual(2048);
    expect(json.startsWith(preview)).toBe(true);
  });

  test("a result over 16 KB is kept as its size and a 2 KB preview; one up to 16 KB is kept whole", async () => {
    const agent = await connectAgent();
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Read", notes: "z".repeat(20_000) }] });
    const found = await agent.call("find_todos", {});
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });

    const [entry] = (await agent.call("find_activity", {})).data.activity;
    const [, read] = entry.trace.calls;

    expect(read.result).toEqual({
      truncated: true,
      bytes: JSON.stringify(found.data).length,
      preview: JSON.stringify(found.data).slice(0, 2048),
    });
    expect(entry.trace.calls[2].result).toMatchObject({ todos: [{ title: "Gym" }] });
  });

  test("a session with an input over 1 MB still records every call and answers find_activity", async () => {
    const agent = await connectAgent();

    const big = await agent.call("find_todos", { text: "y".repeat(1_100_000) });
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });
    const activity = await agent.call("find_activity", {});

    expect(big.isError).toBe(false);
    expect(activity.isError).toBe(false);
    expect(activity.data.activity[0].trace.calls.map((c: any) => c.tool)).toEqual(["find_todos", "save_todos"]);
  });

  test("an entry's Trace holds the latest 20 calls up to the change, and says how many earlier calls it left out", async () => {
    const agent = await connectAgent();
    for (let i = 0; i < 25; i++) await agent.call("find_todos", { text: `look ${i}` });
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });
    await agent.call("find_todos", { text: "after the change" });

    const [entry] = (await agent.call("find_activity", {})).data.activity;

    expect(entry.trace.calls).toHaveLength(20);
    expect(entry.trace.calls[0].input.text).toBe("look 6");
    expect(entry.trace.calls.at(-1).tool).toBe("save_todos");
    expect(entry.trace.calls_left_out).toBe(6);
  });

  test("an entry's Trace with no earlier calls left out says 0", async () => {
    const agent = await connectAgent();
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });
    const [entry] = (await agent.call("find_activity", {})).data.activity;
    expect(entry.trace.calls_left_out).toBe(0);
  });

  test("two changes in one session each show the calls up to their own change", async () => {
    const agent = await connectAgent();
    await agent.call("save_todos", { reason: "First", todos: [{ title: "Gym" }] });
    await agent.call("save_todos", { reason: "Second", todos: [{ title: "Swim" }] });

    const [second, first] = (await agent.call("find_activity", {})).data.activity;

    expect(first.trace.calls.map((c: any) => c.input.reason)).toEqual(["First"]);
    expect(second.trace.calls.map((c: any) => c.input.reason)).toEqual(["First", "Second"]);
  });

  test("a change still succeeds when its call cannot be finished in the Trace", async () => {
    const real = createTestBackend();
    const backend: BackendPort = {
      query: (fn, ...args) => real.query(fn, ...args),
      mutation: (fn, ...args) =>
        getFunctionName(fn) === getFunctionName(api.traces.finishCall) ? Promise.reject(new Error("store down")) : real.mutation(fn, ...args),
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const agent = await connectAgent({ backend });

    const saved = await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });

    expect(saved.isError).toBe(false);
    const [entry] = (await agent.call("find_activity", {})).data.activity;
    expect(entry.trace.calls).toEqual([expect.objectContaining({ tool: "save_todos" })]);
    expect(entry.trace.calls[0].result).toBeUndefined();
    expect(entry.trace.calls[0].unfinished).toBe(true);
  });

  test("a finished call is not marked unfinished", async () => {
    const agent = await connectAgent();
    await agent.call("save_todos", { reason: "Add", todos: [{ title: "Gym" }] });
    const [entry] = (await agent.call("find_activity", {})).data.activity;
    expect(entry.trace.calls[0]).not.toHaveProperty("unfinished");
  });

  test("one find_activity answer shows at most 200 Trace calls in all, and each entry still counts what it left out", async () => {
    const agent = await connectAgent();
    for (let i = 0; i < 25; i++) await agent.call("find_todos", { text: `look ${i}` });
    for (let i = 0; i < 12; i++) await agent.call("save_todos", { reason: `Save ${i}`, todos: [{ title: `Todo ${i}` }] });

    const entries = (await agent.call("find_activity", {})).data.activity;

    expect(entries).toHaveLength(12);
    expect(entries.reduce((total: number, e: any) => total + e.trace.calls.length, 0)).toBe(200);
    for (const entry of entries) {
      const save = Number(entry.reason.split(" ")[1]);
      expect(entry.trace.calls.length + entry.trace.calls_left_out).toBe(25 + save + 1);
    }
    expect(entries.at(-1).trace.calls).toHaveLength(0);
  });
});

describe("Trace in the words the Agent reads", () => {
  test("the server instructions and the find_activity description say a Trace is one Claude client's calls with no gap over 30 minutes", async () => {
    const agent = await connectAgent();
    const instructions = agent.client.getInstructions() ?? "";
    const { tools } = await agent.client.listTools();
    const description = tools.find((t) => t.name === "find_activity")!.description!;

    expect(instructions).toMatch(/A Trace is the record of the tool calls one Claude client made with no gap over 30 minutes between them/);
    expect(description).toMatch(/one Claude client made with no gap over 30 minutes/);
    expect(description).toMatch(/`session_id` is the Claude client's id/);
    expect(description).not.toMatch(/session's/);
  });
});
