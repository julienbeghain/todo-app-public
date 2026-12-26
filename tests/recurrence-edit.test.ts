/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, test, vi } from "vitest";
import { connectAgent } from "./agent";

afterEach(() => vi.useRealTimers());

/** The clock stands on Sunday 2026-11-29, 12:00 in London; a weekly Saturday Recurrence starts on 2026-12-05. */
async function weekly(extra: Record<string, unknown> = {}, due: Record<string, string> = { date: "2026-12-05", time: "09:00", kind: "floating" }) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
  const agent = await connectAgent();
  const saved = await agent.call("save_todos", {
    timezone: "Europe/London",
    reason: "Seed",
    todos: [{ title: "Take vitamins", notes: "With food", labels: ["Health"], schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA" }, due, ...extra }],
  });
  const id: string = saved.data.todos[0].id;
  const edit = (fields: Record<string, unknown>, reason = "Edit the Recurrence") =>
    agent.call("save_todos", { timezone: "Europe/London", reason, todos: [{ id, ...fields }] });
  const range = (from: string, to: string) => agent.call("find_todos", { timezone: "Europe/London", due: { from, to } });
  return { agent, id, saved, edit, range };
}

describe("the Skip condition of a Recurrence", () => {
  test("an entry that creates a Recurrence can set one, and a Recurrence id in find_todos returns the Recurrence with it", async () => {
    const { agent, id, saved } = await weekly({ skip_condition: "Skip when I am travelling" });

    expect(saved.data.todos[0]).toMatchObject({ id, skip_condition: "Skip when I am travelling" });
    const found = await agent.call("find_todos", { timezone: "Europe/London", ids: [id] });
    expect(found.data.todos).toHaveLength(1);
    expect(found.data.todos[0]).toMatchObject({
      id,
      title: "Take vitamins",
      skip_condition: "Skip when I am travelling",
      schedules: [{ from: "2026-12-05", rrule: "FREQ=WEEKLY;BYDAY=SA" }],
    });
    expect(found.data.todos[0].status).toBeUndefined();
  });

  test("an Occurrence shows the Skip condition of its Recurrence", async () => {
    const { range } = await weekly({ skip_condition: "Skip when I am travelling" });

    const found = await range("2026-12-01", "2026-12-07");

    expect(found.data.todos[0]).toMatchObject({ original_date: "2026-12-05", skip_condition: "Skip when I am travelling" });
  });

  test("a filter returns every Recurrence that has a Skip condition, and nothing else", async () => {
    const { agent, id } = await weekly({ skip_condition: "Skip when I am travelling" });
    await agent.call("save_todos", {
      timezone: "Europe/London",
      reason: "Seed",
      todos: [
        { title: "Water plants", schedule: { rrule: "FREQ=DAILY" }, due: { date: "2026-12-01" } },
        { title: "Buy milk" },
      ],
    });

    const found = await agent.call("find_todos", { timezone: "Europe/London", has_skip_condition: true });

    expect(found.data.todos.map((t: any) => t.id)).toEqual([id]);
    expect(found.data.occurrences_left_out).toBe(0);
  });
});

describe("editing a Recurrence by its id", () => {
  test("a change to its Todo fields reaches every Occurrence that did not change that field", async () => {
    const { edit, range, agent, id } = await weekly();
    await agent.call("save_todos", { timezone: "Europe/London", reason: "Own note", todos: [{ id: `${id}:2026-12-12`, notes: "With breakfast" }] });

    const saved = await edit({ title: "Take vitamins dose", notes: "With lunch", labels: ["Health", "Weekly"], source: "email", due: { date: "2026-12-05", time: "10:00", kind: "floating" } });

    expect(saved.isError).toBe(false);
    expect(saved.data.todos[0]).toMatchObject({ id, title: "Take vitamins dose", notes: "With lunch", source: "email" });
    const found = (await range("2026-12-01", "2026-12-20")).data.todos;
    expect(found.map((t: any) => [t.original_date, t.title, t.notes, t.due.time, t.labels, t.source])).toEqual([
      ["2026-12-05", "Take vitamins dose", "With lunch", "10:00", ["Health", "Weekly"], "email"],
      ["2026-12-12", "Take vitamins dose", "With breakfast", "10:00", ["Health", "Weekly"], "email"],
      ["2026-12-19", "Take vitamins dose", "With lunch", "10:00", ["Health", "Weekly"], "email"],
    ]);
  });

  test("null clears notes and source", async () => {
    const { edit, agent, id } = await weekly({ source: "chat" });

    await edit({ notes: null, source: null });

    const found = (await agent.call("find_todos", { timezone: "Europe/London", ids: [id] })).data.todos[0];
    expect(found.notes).toBeUndefined();
    expect(found.source).toBeUndefined();
  });

  test("a Skip condition is set by id and null clears it", async () => {
    const { edit, agent, id } = await weekly();
    const withSkip = () => agent.call("find_todos", { timezone: "Europe/London", has_skip_condition: true });

    await edit({ skip_condition: "Skip when I am travelling" });
    expect((await withSkip()).data.todos.map((t: any) => [t.id, t.skip_condition])).toEqual([[id, "Skip when I am travelling"]]);

    await edit({ skip_condition: null });
    expect((await withSkip()).data.todos).toEqual([]);
    expect((await agent.call("find_todos", { timezone: "Europe/London", ids: [id] })).data.todos[0].skip_condition).toBeUndefined();
  });

  test("the first date, the Status, the Schedules and an empty Skip condition are refused, and nothing is saved", async () => {
    const { edit, agent, id } = await weekly();

    for (const [fields, code] of [
      [{ due: { date: "2026-12-12" } }, "INVALID_DUE"],
      [{ due: null }, "INVALID_DUE"],
      [{ status: "done" }, "INVALID_TODO"],
      [{ skip_condition: "  " }, "INVALID_TODO"],
    ] as const) {
      const refused = await edit({ title: "Changed", ...fields });
      expect(refused.isError).toBe(true);
      expect(refused.data.error.code).toBe(code);
    }
    expect((await agent.call("find_todos", { timezone: "Europe/London", ids: [id] })).data.todos[0].title).toBe("Take vitamins");
  });

  test("a Skip condition on a Todo that is not a Recurrence is refused", async () => {
    const { agent } = await weekly();

    const refused = await agent.call("save_todos", { reason: "x", todos: [{ title: "Buy milk", skip_condition: "when away" }] });

    expect(refused.data.error).toMatchObject({ code: "INVALID_TODO", field: "skip_condition" });
  });
});

describe("Activity for a Recurrence", () => {
  test("its creation and each edit are recorded, and found by its id", async () => {
    const { agent, id, edit } = await weekly();

    await edit({ skip_condition: "Skip when I am travelling" }, "Owner travels often");
    await edit({ skip_condition: "Skip when I am travelling" }, "Same again");

    const { activity } = (await agent.call("find_activity", { timezone: "Europe/London", todo_id: id })).data;
    expect(activity.map((a: any) => [a.kind, a.reason])).toEqual([["updated", "Owner travels often"], ["created", "Seed"]]);
    expect(activity[0]).toMatchObject({
      actor: "agent",
      before: { id, title: "Take vitamins" },
      after: { id, skip_condition: "Skip when I am travelling", schedules: [{ rrule: "FREQ=WEEKLY;BYDAY=SA" }] },
    });
    expect(activity[0].before.skip_condition).toBeUndefined();
    expect(activity[0].trace.calls.at(-1).tool).toBe("save_todos");
    expect(activity[1].before).toBeUndefined();
    expect(activity[1].after).toMatchObject({ id, title: "Take vitamins" });
  });
});
