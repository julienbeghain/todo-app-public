/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, test, vi } from "vitest";
import { connectAgent } from "./agent";

afterEach(() => vi.useRealTimers());

/** The clock stands on Sunday 2026-11-29, 12:00 in London; a weekly Saturday Recurrence starts on 2026-12-05. */
async function weekly(due: Record<string, string> = { date: "2026-12-05", time: "09:00", kind: "floating" }) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
  const agent = await connectAgent();
  const saved = await agent.call("save_todos", {
    timezone: "Europe/London",
    reason: "Seed",
    todos: [{ title: "Take vitamins", notes: "With food", labels: ["Health"], source: "chat", schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA" }, due }],
  });
  const recurrence: string = saved.data.todos[0].id;
  const change = (date: string, fields: Record<string, unknown>, reason = "Change one date") =>
    agent.call("save_todos", { timezone: "Europe/London", reason, todos: [{ id: `${recurrence}:${date}`, ...fields }] });
  const range = (from: string, to: string, status?: string) =>
    agent.call("find_todos", { timezone: "Europe/London", due: { from, to }, ...(status && { status }) });
  return { agent, recurrence, change, range };
}

const dates = (result: { data: any }) => (result.data.todos as any[]).map((t) => t.due.date);

describe("changing one Occurrence by its id", () => {
  test("marking one Done changes only that date", async () => {
    const { recurrence, change, range } = await weekly();

    const saved = await change("2026-12-12", { status: "done" });

    expect(saved.isError).toBe(false);
    expect(saved.data.todos[0]).toMatchObject({
      id: `${recurrence}:2026-12-12`,
      recurrence_id: recurrence,
      original_date: "2026-12-12",
      status: "done",
      title: "Take vitamins",
    });
    expect(dates(await range("2026-12-01", "2026-12-31"))).toEqual(["2026-12-05", "2026-12-19", "2026-12-26"]);
    const done = await range("2026-12-01", "2026-12-31", "done");
    expect(done.data.todos.map((t: any) => [t.id, t.status, t.due.date])).toEqual([[`${recurrence}:2026-12-12`, "done", "2026-12-12"]]);
  });

  test("dropping one skips that date and the series carries on", async () => {
    const { agent, change, range } = await weekly();

    await change("2026-12-05", { status: "dropped" });

    expect(dates(await range("2026-12-01", "2026-12-31"))).toEqual(["2026-12-12", "2026-12-19", "2026-12-26"]);
    expect(dates(await agent.call("find_todos", { timezone: "Europe/London" }))).toEqual(["2026-12-12"]);
    expect(dates(await range("2026-12-01", "2026-12-31", "dropped"))).toEqual(["2026-12-05"]);
    expect(dates(await agent.call("find_todos", { timezone: "Europe/London", status: "dropped" }))).toEqual(["2026-12-05"]);
  });

  test("a changed Occurrence shows its own notes and takes every other field from its Recurrence", async () => {
    const { change, range } = await weekly();

    await change("2026-12-12", { notes: "With breakfast this time" });

    const found = (await range("2026-12-05", "2026-12-19")).data.todos;
    expect(found.map((t: any) => t.notes)).toEqual(["With food", "With breakfast this time", "With food"]);
    expect(found[1]).toMatchObject({ title: "Take vitamins", labels: ["Health"], source: "chat", status: "open", due: { time: "09:00", kind: "floating" } });
  });

  test("moving the time keeps the id, and an Occurrence changed twice is one Occurrence", async () => {
    const { recurrence, change, range } = await weekly();

    await change("2026-12-12", { due: { date: "2026-12-12", time: "10:30", kind: "floating" } });
    const second = await change("2026-12-12", { status: "done" });

    expect(second.data.todos[0]).toMatchObject({ id: `${recurrence}:2026-12-12`, due: { time: "10:30" }, status: "done" });
    const done = await range("2026-12-01", "2026-12-31", "done");
    expect(done.data.todos).toHaveLength(1);
    expect(done.data.todos[0]).toMatchObject({ id: `${recurrence}:2026-12-12`, due: { date: "2026-12-12", time: "10:30" } });
    expect(dates(await range("2026-12-01", "2026-12-31"))).toEqual(["2026-12-05", "2026-12-19", "2026-12-26"]);
  });

  test("a moved time shows once, at its new time, in the open list", async () => {
    const { range, change } = await weekly();

    await change("2026-12-12", { due: { date: "2026-12-12", time: "10:30", kind: "floating" } });

    const found = (await range("2026-12-12", "2026-12-12")).data.todos;
    expect(found).toHaveLength(1);
    expect(found[0].due.time).toBe("10:30");
  });

  test("a change that alters nothing stores nothing and writes no Activity", async () => {
    const { agent, recurrence, change } = await weekly();

    await change("2026-12-12", { notes: "With food", status: "open" });

    expect((await agent.call("find_activity", { timezone: "UTC", todo_id: `${recurrence}:2026-12-12` })).data.activity).toEqual([]);
  });

  test("a date the Schedule does not give is refused, and so is an unknown Recurrence", async () => {
    const { change, agent } = await weekly();

    const monday = await change("2026-12-07", { status: "done" });
    expect(monday.isError).toBe(true);
    expect(monday.data.error.code).toBe("UNKNOWN_TODO");
    const unknown = await agent.call("save_todos", { reason: "x", todos: [{ id: "nope:2026-12-12", status: "done" }] });
    expect(unknown.data.error.code).toBe("UNKNOWN_TODO");
  });

  test("a field an Occurrence does not carry of its own is refused, and nothing is saved", async () => {
    const { change, range } = await weekly();

    const refused = await change("2026-12-12", { status: "done", title: "Other" });

    expect(refused.data.error.code).toBe("INVALID_TODO");
    expect(dates(await range("2026-12-01", "2026-12-31"))).toHaveLength(4);
  });
});

describe("Activity for an Occurrence", () => {
  test("each change records who, before, after, the Reason and the Trace", async () => {
    const { agent, recurrence, change } = await weekly();

    await change("2026-12-12", { notes: "With breakfast" }, "Owner said which meal");
    await change("2026-12-12", { status: "done" }, "Taken");

    const { activity } = (await agent.call("find_activity", { timezone: "Europe/London", todo_id: `${recurrence}:2026-12-12` })).data;
    expect(activity).toHaveLength(2);
    expect(activity[0]).toMatchObject({
      todo_id: `${recurrence}:2026-12-12`,
      actor: "agent",
      kind: "updated",
      reason: "Taken",
      before: { id: `${recurrence}:2026-12-12`, status: "open", notes: "With breakfast" },
      after: { id: `${recurrence}:2026-12-12`, status: "done", notes: "With breakfast" },
    });
    expect(activity[0].trace.calls.at(-1).tool).toBe("save_todos");
    expect(activity[1]).toMatchObject({ reason: "Owner said which meal", before: { notes: "With food" }, after: { notes: "With breakfast" } });
  });

  test("the entries of one Occurrence are found by its id", async () => {
    const { agent, recurrence, change } = await weekly();
    await change("2026-12-12", { status: "done" });
    await change("2026-12-19", { status: "dropped" });

    const found = await agent.call("find_activity", { timezone: "UTC", todo_id: `${recurrence}:2026-12-12` });

    expect(found.data.activity.map((e: any) => e.after.status)).toEqual(["done"]);
  });
});

describe("deleting an Occurrence", () => {
  test("is refused with a message to drop it, and nothing is deleted", async () => {
    const { agent, recurrence, change, range } = await weekly();
    await change("2026-12-12", { status: "done" });
    const plain = await agent.call("save_todos", { reason: "Seed", todos: [{ title: "Plain" }] });

    const refused = await agent.call("delete_todos", { reason: "Mistake", ids: [plain.data.todos[0].id, `${recurrence}:2026-12-12`] });

    expect(refused.isError).toBe(true);
    expect(refused.data.error.code).toBe("OCCURRENCE_NOT_DELETABLE");
    expect(refused.data.error.message).toMatch(/drop/i);
    expect((await agent.call("find_todos", { ids: [plain.data.todos[0].id] })).data.todos).toHaveLength(1);
    expect(dates(await range("2026-12-01", "2026-12-31", "done"))).toEqual(["2026-12-12"]);
  });
});

describe("stored Occurrences stay out of plain Todo reads", () => {
  test("a Todo list with no range shows no stored Occurrence twice", async () => {
    const { agent, change } = await weekly();
    await change("2026-12-05", { notes: "Changed" });

    const found = await agent.call("find_todos", { timezone: "Europe/London" });

    expect(found.data.todos).toHaveLength(1);
    expect(found.data.todos[0]).toMatchObject({ notes: "Changed", original_date: "2026-12-05" });
  });
});
