/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, test, vi } from "vitest";
import { connectAgent } from "./agent";

afterEach(() => vi.useRealTimers());

const TZ = "Europe/London";

/** The clock stands on Sunday 2026-11-29, 12:00 in London. */
async function start() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
  const agent = await connectAgent();
  const save = (todos: Record<string, unknown>[], reason = "Change") => agent.call("save_todos", { timezone: TZ, reason, todos });
  const find = (args: Record<string, unknown> = {}) => agent.call("find_todos", { timezone: TZ, ...args });
  const activity = async (todoId: string) => (await agent.call("find_activity", { timezone: TZ, todo_id: todoId })).data.activity;
  return { agent, save, find, activity };
}

describe("Activity across a change of id", () => {
  test("an Occurrence made from a Todo shows the history from before the conversion", async () => {
    const { save, activity } = await start();
    const todoId: string = (await save([{ title: "Take vitamins", due: { date: "2026-12-05" } }], "Created")).data.todos[0].id;
    await save([{ id: todoId, notes: "With food" }], "Added a note");
    const recurrence: string = (await save([{ id: todoId, schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA" } }], "Make it weekly")).data.todos[0].id;
    await save([{ id: `${recurrence}:2026-12-05`, status: "done" }], "Took it");

    const reasons = (await activity(`${recurrence}:2026-12-05`)).map((entry: any) => entry.reason);

    expect(reasons).toEqual(["Took it", "Make it weekly", "Added a note", "Created"]);
  });

  test("a Todo kept after a split shows the history it had as an Occurrence", async () => {
    const { save, activity } = await start();
    const recurrence: string = (await save([{ title: "Take vitamins", schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA" }, due: { date: "2026-12-05" } }], "Created")).data.todos[0].id;
    await save([{ id: `${recurrence}:2026-12-26`, notes: "Evening" }], "Moved to the evening");

    const kept = (await save([{ id: recurrence, schedule: { from: "2026-12-20", rrule: "FREQ=WEEKLY;BYDAY=SU" } }], "Sundays")).data.todos[0].kept_as_todos;

    const reasons = (await activity(kept[0].id)).map((entry: any) => entry.reason);
    expect(reasons).toEqual(["Sundays", "Moved to the evening"]);
  });
});

describe("a Schedule counted from the last Done after a split", () => {
  test("a COUNT counts only the Occurrences settled since the Schedule started", async () => {
    const { save, find } = await start();
    const recurrence: string = (await save([{ title: "Clean the filter", schedule: { rrule: "FREQ=DAILY" }, due: { date: "2026-11-29" } }], "Created")).data.todos[0].id;
    await save([{ id: `${recurrence}:2026-11-29`, status: "done" }], "Done");
    await save([{ id: `${recurrence}:2026-11-30`, status: "done" }], "Done");

    await save([{ id: recurrence, schedule: { from: "2026-12-05", rrule: "FREQ=DAILY;COUNT=2", counts_from: "last_done" } }], "Two more");

    const open = async () => (await find({ due: { from: "2026-11-01", to: "2027-12-31" } })).data.todos.map((t: any) => t.original_date);
    expect(await open()).toEqual(["2026-12-05"]);
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    await save([{ id: `${recurrence}:2026-12-05`, status: "done" }], "Done");
    expect(await open()).toEqual(["2026-12-06"]);
    vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
    await save([{ id: `${recurrence}:2026-12-06`, status: "done" }], "Done");
    expect(await open()).toEqual([]);
  });

  test("an earlier settled date never moves the next Occurrence on", async () => {
    const { save, find } = await start();
    const recurrence: string = (await save([{ title: "Clean the filter", schedule: { rrule: "FREQ=DAILY" }, due: { date: "2026-11-27" } }], "Created")).data.todos[0].id;
    await save([{ id: `${recurrence}:2026-11-28`, status: "done" }], "Done");
    await save([{ id: `${recurrence}:2026-11-27`, status: "done" }], "Done");

    await save([{ id: recurrence, schedule: { from: "2026-12-01", rrule: "FREQ=DAILY", counts_from: "last_done" } }], "Count from Done");

    const open = (await find({ due: { from: "2026-11-01", to: "2027-12-31" } })).data.todos.map((t: any) => t.original_date);
    expect(open).toEqual(["2026-12-01"]);
  });
});

describe("switching to counts_from last_done", () => {
  test("a stored open Occurrence the new Schedule no longer gives becomes a one-off Todo and is listed", async () => {
    const { save, find } = await start();
    const recurrence: string = (await save([{ title: "Clean the filter", schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA" }, due: { date: "2026-12-05" } }], "Created")).data.todos[0].id;
    await save([{ id: `${recurrence}:2026-12-19`, notes: "Bring the brush" }], "Note");

    const saved = await save([{ id: recurrence, schedule: { rrule: "FREQ=WEEKLY", counts_from: "last_done" } }], "Count from Done");

    const kept = saved.data.todos[0].kept_as_todos;
    expect(kept.map((t: any) => [t.original_date, t.notes])).toEqual([["2026-12-19", "Bring the brush"]]);
    const todo = (await find({ ids: [kept[0].id] })).data.todos;
    expect(todo.map((t: any) => t.id)).toEqual([kept[0].id]);
  });
});

describe("find_todos with a Recurrence id", () => {
  test("`status` and `due` apply to the Recurrence", async () => {
    const { save, find } = await start();
    const recurrence: string = (await save([{ title: "Take vitamins", schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA" }, due: { date: "2026-12-05" } }], "Created")).data.todos[0].id;
    const ids = (args: Record<string, unknown>) => find({ ids: [recurrence], ...args }).then((r) => r.data.todos.map((t: any) => t.id));

    expect(await ids({ status: "done" })).toEqual([]);
    expect(await ids({ status: "dropped" })).toEqual([]);
    expect(await ids({ due: { from: "2027-02-01", to: "2027-02-28" } })).toEqual([]);
    expect(await ids({})).toContain(recurrence);
    expect(await ids({ due: { from: "2026-12-01", to: "2026-12-10" } })).toContain(recurrence);
  });
});

describe("list_labels", () => {
  test("a Recurrence counts once, so turning a Todo into one keeps the count", async () => {
    const { save, agent } = await start();
    const todoId: string = (await save([{ title: "Take vitamins", labels: ["Health"], due: { date: "2026-12-05" } }])).data.todos[0].id;
    await save([{ title: "Run", labels: ["Health"] }]);
    const count = async () => (await agent.call("list_labels", {})).data.labels.find((l: any) => l.name === "Health").open;
    expect(await count()).toBe(2);

    await save([{ id: todoId, schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA" } }]);

    expect(await count()).toBe(2);
  });
});

describe("checking a Schedule", () => {
  test("COUNT with UNTIL is refused whatever the case", async () => {
    const { save } = await start();

    const saved = await save([{ title: "Run", schedule: { rrule: "FREQ=WEEKLY;COUNT=3;until=20270101T000000Z" }, due: { date: "2026-12-05" } }]);

    expect(saved.isError).toBe(true);
    expect(saved.data.error.code).toBe("INVALID_SCHEDULE");
  });
});
