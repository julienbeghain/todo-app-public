/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, test, vi } from "vitest";
import { connectAgent } from "./agent";

afterEach(() => vi.useRealTimers());

/** The clock stands on Sunday 2026-11-29, 12:00 in London; a weekly Saturday Recurrence starts on 2026-12-05 at 09:00 floating. */
async function weekly(rrule = "FREQ=WEEKLY;BYDAY=SA") {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
  const agent = await connectAgent();
  const saved = await agent.call("save_todos", {
    timezone: "Europe/London",
    reason: "Seed",
    todos: [{ title: "Take vitamins", labels: ["Health"], schedule: { rrule }, due: { date: "2026-12-05", time: "09:00", kind: "floating" } }],
  });
  const id: string = saved.data.todos[0].id;
  const edit = (fields: Record<string, unknown>, reason = "Change the Recurrence") =>
    agent.call("save_todos", { timezone: "Europe/London", reason, todos: [{ id, ...fields }] });
  const dates = async (from: string, to: string) =>
    (await agent.call("find_todos", { timezone: "Europe/London", due: { from, to } })).data.todos.map((t: any) => t.due.date).sort();
  const drop = (date: string) =>
    agent.call("save_todos", { timezone: "Europe/London", reason: "Skipped", todos: [{ id: `${id}:${date}`, status: "dropped" }] });
  return { agent, id, edit, dates, drop };
}

describe("splitting a Schedule from a date", () => {
  test("dates before `from` keep the earlier Schedule and dates from it follow the new one", async () => {
    const { edit, dates, agent, id } = await weekly();

    const saved = await edit({ schedule: { from: "2026-12-20", rrule: "FREQ=WEEKLY;BYDAY=SU" } });

    expect(saved.isError).toBe(false);
    expect(saved.data.todos[0].schedules).toEqual([
      { from: "2026-12-05", rrule: "FREQ=WEEKLY;BYDAY=SA", counts_from: "fixed_dates" },
      { from: "2026-12-20", rrule: "FREQ=WEEKLY;BYDAY=SU", counts_from: "fixed_dates" },
    ]);
    expect(await dates("2026-12-01", "2027-01-10")).toEqual([
      "2026-12-05", "2026-12-12", "2026-12-19", "2026-12-20", "2026-12-27", "2027-01-03", "2027-01-10",
    ]);
    expect((await agent.call("find_todos", { timezone: "Europe/London" })).data.todos.map((t: any) => t.id)).toEqual([`${id}:2026-12-05`]);
  });

  test("a stored future Occurrence that no longer fits stays as a one-off Todo on its date, and the answer lists it", async () => {
    const { edit, agent, id, dates } = await weekly();
    await agent.call("save_todos", { timezone: "Europe/London", reason: "Note", todos: [{ id: `${id}:2026-12-26`, notes: "Take in the evening" }] });
    await agent.call("save_todos", { timezone: "Europe/London", reason: "Note", todos: [{ id: `${id}:2026-12-12`, notes: "With breakfast" }] });

    const saved = await edit({ schedule: { from: "2026-12-20", rrule: "FREQ=WEEKLY;BYDAY=SU" } });

    const kept = saved.data.todos[0].kept_as_todos;
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ original_date: "2026-12-26", title: "Take vitamins", notes: "Take in the evening", due: { date: "2026-12-26" } });
    const todo = (await agent.call("find_todos", { timezone: "Europe/London", ids: [kept[0].id] })).data.todos;
    expect(todo).toHaveLength(1);
    expect(todo[0]).toMatchObject({ id: kept[0].id, title: "Take vitamins", status: "open", notes: "Take in the evening", labels: ["Health"], due: { date: "2026-12-26" } });
    expect(todo[0].recurrence_id).toBeUndefined();
    // The date before the split keeps its changed Occurrence.
    const found = (await agent.call("find_todos", { timezone: "Europe/London", due: { from: "2026-12-12", to: "2026-12-12" } })).data.todos;
    expect(found.map((t: any) => [t.id, t.notes])).toEqual([[`${id}:2026-12-12`, "With breakfast"]]);
    expect(await dates("2026-12-20", "2026-12-28")).toEqual(["2026-12-20", "2026-12-26", "2026-12-27"]);
  });

  test("a split refuses a `from` that is not a date after the first date, a bad RRULE, and `from` on a new Recurrence; nothing changes", async () => {
    const { edit, agent, id } = await weekly();

    for (const schedule of [
      { from: "2026-12-04", rrule: "FREQ=WEEKLY;BYDAY=SU" },
      { from: "next week", rrule: "FREQ=WEEKLY;BYDAY=SU" },
      { from: "2026-12-20", rrule: "FREQ=SOMETIMES" },
    ]) {
      const refused = await edit({ schedule });
      expect(refused.isError).toBe(true);
      expect(refused.data.error.code).toBe("INVALID_SCHEDULE");
    }
    const created = await agent.call("save_todos", {
      timezone: "Europe/London",
      reason: "New",
      todos: [{ title: "X", due: { date: "2026-12-01" }, schedule: { from: "2026-12-01", rrule: "FREQ=DAILY" } }],
    });
    expect(created.data.error.code).toBe("INVALID_SCHEDULE");
    expect((await agent.call("find_todos", { timezone: "Europe/London", ids: [id] })).data.todos[0].schedules).toHaveLength(1);
  });
});

describe("changing the end of a Schedule", () => {
  test("a course of 10 is extended by one day after a Dropped dose", async () => {
    const { edit, dates, drop } = await weekly("FREQ=DAILY;COUNT=10");
    expect(await dates("2026-12-01", "2026-12-31")).toHaveLength(10);
    await drop("2026-12-07");

    const saved = await edit({ schedule: { rrule: "FREQ=DAILY;COUNT=11" } });

    expect(saved.isError).toBe(false);
    expect(saved.data.todos[0].schedules).toEqual([{ from: "2026-12-05", rrule: "FREQ=DAILY;COUNT=11", counts_from: "fixed_dates" }]);
    expect(saved.data.todos[0].kept_as_todos).toBeUndefined();
    const found = await dates("2026-12-01", "2026-12-31");
    // 11 dates now, one of them Dropped and so not open.
    expect(found).toHaveLength(10);
    expect(found).not.toContain("2026-12-07");
    expect(found.at(-1)).toBe("2026-12-15");
  });

  test("the end date can be changed, and a change to the last Schedule leaves the earlier ones alone", async () => {
    const { edit, dates } = await weekly();
    await edit({ schedule: { from: "2026-12-20", rrule: "FREQ=WEEKLY;BYDAY=SU" } });

    await edit({ schedule: { rrule: "FREQ=WEEKLY;BYDAY=SU;UNTIL=20261231T000000Z" } });

    expect(await dates("2026-12-01", "2027-02-01")).toEqual(["2026-12-05", "2026-12-12", "2026-12-19", "2026-12-20", "2026-12-27"]);
  });

  test("a shorter end turns a stored Occurrence past it into a one-off Todo, and lists it", async () => {
    const { edit, agent, id } = await weekly();
    await agent.call("save_todos", { timezone: "Europe/London", reason: "Done", todos: [{ id: `${id}:2026-12-19`, status: "done" }] });

    const saved = await edit({ schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA;COUNT=2" } });

    expect(saved.data.todos[0].kept_as_todos.map((t: any) => [t.original_date, t.status])).toEqual([["2026-12-19", "done"]]);
  });
});

describe("stopping a Recurrence", () => {
  test("setting its end keeps the history readable and stops later dates", async () => {
    const { edit, agent, id, dates } = await weekly();
    await agent.call("save_todos", { timezone: "Europe/London", reason: "Taken", todos: [{ id: `${id}:2026-12-05`, status: "done" }] });
    vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));

    await edit({ schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA;UNTIL=20261212" } }, "The owner stopped it");

    expect(await dates("2026-12-01", "2027-03-01")).toEqual(["2026-12-12"]);
    const done = await agent.call("find_todos", { timezone: "Europe/London", status: "done" });
    expect(done.data.todos.map((t: any) => t.id)).toEqual([`${id}:2026-12-05`]);
    expect((await agent.call("find_todos", { timezone: "Europe/London", ids: [id] })).data.todos[0].title).toBe("Take vitamins");
    const missed = await agent.call("find_todos", { timezone: "Europe/London", status: "missed", due: { from: "2026-12-01", to: "2027-03-01" } });
    expect(missed.data.todos.map((t: any) => t.due.date)).toEqual([]);
  });
});

describe("deleting a Recurrence", () => {
  test("deletes it and its stored Occurrences, and a later change to one is unknown", async () => {
    const { agent, id, dates } = await weekly();
    await agent.call("save_todos", { timezone: "Europe/London", reason: "Taken", todos: [{ id: `${id}:2026-12-05`, status: "done" }] });
    await agent.call("save_todos", { timezone: "Europe/London", reason: "Skip", todos: [{ id: `${id}:2026-12-12`, status: "dropped" }] });
    const other = await agent.call("save_todos", { timezone: "Europe/London", reason: "Other", todos: [{ title: "Buy milk" }] });

    const result = await agent.call("delete_todos", { reason: "Mistake", ids: [id] });

    expect(result.isError).toBe(false);
    expect(result.data.deleted.map((d: any) => d.id)).toEqual([id]);
    expect(await dates("2026-12-01", "2027-03-01")).toEqual([]);
    for (const status of ["open", "done", "dropped"]) {
      const found = (await agent.call("find_todos", { timezone: "Europe/London", status })).data.todos;
      expect(found.map((t: any) => t.title)).toEqual(status === "open" ? ["Buy milk"] : []);
    }
    expect((await agent.call("find_todos", { timezone: "Europe/London", ids: [id] })).data.todos).toEqual([]);
    const again = await agent.call("save_todos", { timezone: "Europe/London", reason: "Late", todos: [{ id: `${id}:2026-12-19`, status: "done" }] });
    expect(again.data.error.code).toBe("UNKNOWN_TODO");
    expect(other.data.todos).toHaveLength(1);
  });

  test("a Todo kept as one-off after a split survives the deletion of its Recurrence", async () => {
    const { agent, id, edit } = await weekly();
    await agent.call("save_todos", { timezone: "Europe/London", reason: "Note", todos: [{ id: `${id}:2026-12-26`, notes: "Evening" }] });
    const kept = (await edit({ schedule: { from: "2026-12-20", rrule: "FREQ=WEEKLY;BYDAY=SU" } })).data.todos[0].kept_as_todos;

    await agent.call("delete_todos", { reason: "Mistake", ids: [id] });

    expect((await agent.call("find_todos", { timezone: "Europe/London", ids: [kept[0].id] })).data.todos).toHaveLength(1);
  });

  test("an unknown id mixed with a Recurrence id deletes nothing", async () => {
    const { agent, id, dates } = await weekly();

    const result = await agent.call("delete_todos", { reason: "Mistake", ids: [id, "nope"] });

    expect(result.data.error.code).toBe("UNKNOWN_TODO");
    expect((await dates("2026-12-01", "2026-12-31")).length).toBeGreaterThan(0);
  });
});

describe("Activity of the lifecycle", () => {
  test("a split, an end change and a deletion are each recorded under the Recurrence id with their Reason", async () => {
    const { agent, id, edit } = await weekly();
    await agent.call("save_todos", { timezone: "Europe/London", reason: "Note", todos: [{ id: `${id}:2026-12-26`, notes: "Evening" }] });
    const kept = (await edit({ schedule: { from: "2026-12-20", rrule: "FREQ=WEEKLY;BYDAY=SU" } }, "From 20 December, Sundays")).data.todos[0].kept_as_todos;
    await edit({ schedule: { rrule: "FREQ=WEEKLY;BYDAY=SU;COUNT=3" } }, "A course of three Sundays");
    await agent.call("delete_todos", { reason: "Mistake", ids: [id] });

    const activity = (await agent.call("find_activity", { timezone: "Europe/London", todo_id: id })).data.activity;

    expect(activity.map((e: any) => [e.kind, e.reason])).toEqual([
      ["deleted", "Mistake"],
      ["updated", "A course of three Sundays"],
      ["updated", "From 20 December, Sundays"],
      ["created", "Seed"],
    ]);
    expect(activity[2].before.schedules).toHaveLength(1);
    expect(activity[2].after.schedules.map((s: any) => s.rrule)).toEqual(["FREQ=WEEKLY;BYDAY=SA", "FREQ=WEEKLY;BYDAY=SU"]);
    expect(activity[2].after.kept_as_todos).toBeUndefined();
    expect(activity[0].before.id).toBe(id);
    const oneOff = (await agent.call("find_activity", { timezone: "Europe/London", todo_id: kept[0].id })).data.activity;
    expect(oneOff.map((e: any) => [e.kind, e.reason])).toEqual([["updated", "From 20 December, Sundays"], ["updated", "Note"]]);
    expect(oneOff[0].after.id).toBe(kept[0].id);
  });

  test("deleting a Recurrence records the deletion of each stored Occurrence", async () => {
    const { agent, id } = await weekly();
    await agent.call("save_todos", { timezone: "Europe/London", reason: "Taken", todos: [{ id: `${id}:2026-12-05`, status: "done" }] });

    await agent.call("delete_todos", { reason: "Mistake", ids: [id] });

    const entries = (await agent.call("find_activity", { timezone: "Europe/London", todo_id: `${id}:2026-12-05` })).data.activity;
    expect(entries.map((e: any) => [e.kind, e.reason])).toEqual([["deleted", "Mistake"], ["updated", "Taken"]]);
  });
});
