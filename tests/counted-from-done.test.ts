/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, test, vi } from "vitest";
import { connectAgent } from "./agent";

afterEach(() => vi.useRealTimers());

const at = (iso: string) => vi.setSystemTime(new Date(iso));

/** A Recurrence counted from the last Done, saved on Sunday 2026-11-29 12:00 in London. */
async function counted(rrule: string, first: string, countsFrom: string | null = "last_done") {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-11-29T12:00:00Z");
  const agent = await connectAgent();
  const saved = await agent.call("save_todos", {
    timezone: "Europe/London",
    reason: "Seed",
    todos: [{ title: "Clean the filter", schedule: { rrule, ...(countsFrom && { counts_from: countsFrom }) }, due: { date: first } }],
  });
  const recurrence: string = saved.data.todos[0].id;
  const find = (args: Record<string, unknown> = {}) => agent.call("find_todos", { timezone: "Europe/London", ...args });
  const settle = (date: string, status: string, timezone = "Europe/London") =>
    agent.call("save_todos", { timezone, reason: "Owner did it", todos: [{ id: `${recurrence}:${date}`, status }] });
  const open = async () => (await find({ due: { from: "2026-01-01", to: "2040-12-31" } })).data.todos.map((t: any) => [t.original_date, t.due.date]);
  return { agent, saved, recurrence, find, settle, open };
}

describe("a Schedule counted from the last Done", () => {
  test("the Schedule records how it counts, and fixed dates by default", async () => {
    const { saved } = await counted("FREQ=WEEKLY", "2026-12-01");
    expect(saved.data.todos[0].schedules[0]).toMatchObject({ rrule: "FREQ=WEEKLY", counts_from: "last_done" });

    const fixed = await counted("FREQ=WEEKLY", "2026-12-01", null);
    expect(fixed.saved.data.todos[0].schedules[0].counts_from).toBe("fixed_dates");
  });

  test("a value other than the two ways of counting refuses the batch", async () => {
    const { agent } = await counted("FREQ=WEEKLY", "2026-12-01");
    const refused = await agent.call("save_todos", {
      reason: "Seed",
      todos: [{ title: "X", schedule: { rrule: "FREQ=WEEKLY", counts_from: "whenever" }, due: { date: "2026-12-01" } }],
    });
    expect(refused.isError).toBe(true);
  });

  test("only one Occurrence is open, however wide the range", async () => {
    const { open } = await counted("FREQ=MONTHLY;INTERVAL=3", "2026-12-10");
    expect(await open()).toEqual([["2026-12-10", "2026-12-10"]]);
  });

  test("a Done on time makes the next Occurrence one interval after the Done date", async () => {
    const { open, settle } = await counted("FREQ=MONTHLY;INTERVAL=3", "2026-12-10");
    at("2026-12-10T09:00:00Z");

    const done = await settle("2026-12-10", "done");

    expect(done.data.todos[0]).toMatchObject({ status: "done" });
    expect(await open()).toEqual([["2027-03-10", "2027-03-10"]]);
  });

  test("a late Done moves the next Occurrence on from the Done date", async () => {
    const { open, settle } = await counted("FREQ=MONTHLY;INTERVAL=3", "2026-12-10");
    at("2026-12-20T09:00:00Z");

    await settle("2026-12-10", "done");

    expect(await open()).toEqual([["2027-03-20", "2027-03-20"]]);
  });

  test("an Occurrence whose date has passed is due today, never on a past date", async () => {
    const { find, recurrence } = await counted("FREQ=WEEKLY", "2026-11-20");

    const today = (await find()).data.todos;
    expect(today).toHaveLength(1);
    expect(today[0]).toMatchObject({ id: `${recurrence}:2026-11-20`, original_date: "2026-11-20", due: { date: "2026-11-29" } });

    at("2026-12-03T08:00:00Z");
    const later = (await find()).data.todos;
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ id: `${recurrence}:2026-11-20`, due: { date: "2026-12-03" } });
  });

  test("a passed date is never overdue or Missed", async () => {
    const { find } = await counted("FREQ=WEEKLY", "2026-11-20");

    expect((await find({ due: "overdue" })).data.todos).toEqual([]);
    expect((await find({ status: "missed", due: { from: "2026-01-01", to: "2026-12-31" } })).data.todos).toEqual([]);
  });

  test("the passed date shows in a range that holds today, and in none that holds only the past date", async () => {
    const { find } = await counted("FREQ=WEEKLY", "2026-11-20");

    expect((await find({ due: { from: "2026-11-29", to: "2026-11-29" } })).data.todos).toHaveLength(1);
    expect((await find({ due: { from: "2026-11-20", to: "2026-11-28" } })).data.todos).toEqual([]);
  });

  test("a Done today on a passed date counts the next one from today", async () => {
    const { open, settle } = await counted("FREQ=WEEKLY", "2026-11-20");

    await settle("2026-11-20", "done");

    expect(await open()).toEqual([["2026-12-06", "2026-12-06"]]);
  });

  test("the Done date is the day of the Done in the owner's zone", async () => {
    const { open, settle } = await counted("FREQ=DAILY;INTERVAL=2", "2026-11-29");
    at("2026-11-30T23:30:00Z"); // already 1 December in Auckland

    await settle("2026-11-29", "done", "Pacific/Auckland");

    expect(await open()).toEqual([["2026-12-03", "2026-12-03"]]);
  });

  test("a Dropped Occurrence skips that date: the next one counts from the date it was due", async () => {
    const { open, settle } = await counted("FREQ=WEEKLY", "2026-12-01");

    await settle("2026-12-01", "dropped");

    expect(await open()).toEqual([["2026-12-08", "2026-12-08"]]);
  });

  test("a count end stops the series after that many settled Occurrences", async () => {
    const { open, settle } = await counted("FREQ=DAILY;COUNT=2", "2026-11-29");

    await settle("2026-11-29", "done");
    at("2026-11-30T12:00:00Z");
    expect(await open()).toEqual([["2026-11-30", "2026-11-30"]]);

    await settle("2026-11-30", "done");
    expect(await open()).toEqual([]);
  });

  test("an end date stops the series when the next date would pass it", async () => {
    const { open, settle } = await counted("FREQ=WEEKLY;UNTIL=20261210", "2026-12-01");
    at("2026-12-01T09:00:00Z");

    await settle("2026-12-01", "done");
    expect(await open()).toEqual([["2026-12-08", "2026-12-08"]]);
    at("2026-12-08T09:00:00Z");
    await settle("2026-12-08", "done");

    expect(await open()).toEqual([]);
  });

  test("a left-out date is skipped when counting the next Occurrence", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at("2026-11-29T12:00:00Z");
    const agent = await connectAgent();
    const made = await agent.call("save_todos", {
      timezone: "Europe/London",
      reason: "Seed",
      todos: [{ title: "Water", schedule: { rrule: "FREQ=WEEKLY", counts_from: "last_done", except_dates: ["2026-12-08"] }, due: { date: "2026-12-01" } }],
    });
    at("2026-12-01T09:00:00Z");

    await agent.call("save_todos", { timezone: "Europe/London", reason: "Done", todos: [{ id: `${made.data.todos[0].id}:2026-12-01`, status: "done" }] });

    const found = (await agent.call("find_todos", { timezone: "Europe/London" })).data.todos;
    expect(found.map((t: any) => t.original_date)).toEqual(["2026-12-15"]);
  });

  test("an id for a date other than the open one is unknown", async () => {
    const { settle } = await counted("FREQ=WEEKLY", "2026-12-01");

    const refused = await settle("2026-12-08", "done");

    expect(refused.isError).toBe(true);
  });

  // Accepted limit (ADR-0005): an Occurrence id is its Recurrence and original date, so the next Occurrence can never
  // take the date of one already settled. A Done one whole interval early skips that date and lands an interval later.
  test("a Done one whole interval early skips the date it would land on", async () => {
    const { open, settle } = await counted("FREQ=DAILY;INTERVAL=7", "2026-12-01");
    at("2026-12-01T09:00:00Z");
    await settle("2026-12-01", "done");
    expect(await open()).toEqual([["2026-12-08", "2026-12-08"]]);

    await settle("2026-12-08", "done");

    expect(await open()).toEqual([["2026-12-15", "2026-12-15"]]);
  });
});
