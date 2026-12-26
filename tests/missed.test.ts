/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, test, vi } from "vitest";
import { connectAgent } from "./agent";

afterEach(() => vi.useRealTimers());

/** A weekly Saturday Recurrence (Floating 09:00) from 2026-11-07; the clock stands on Sunday 2026-11-29, 12:00 in London. */
async function weekly(due: Record<string, string> = { date: "2026-11-07", time: "09:00", kind: "floating" }) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
  const agent = await connectAgent();
  const saved = await agent.call("save_todos", {
    timezone: "Europe/London",
    reason: "Seed",
    todos: [{ title: "Take vitamins", schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA" }, due }],
  });
  const recurrence: string = saved.data.todos[0].id;
  const find = (args: Record<string, unknown>) => agent.call("find_todos", { timezone: "Europe/London", ...args });
  const change = (date: string, fields: Record<string, unknown>) =>
    agent.call("save_todos", { timezone: "Europe/London", reason: "Change", todos: [{ id: `${recurrence}:${date}`, ...fields }] });
  return { agent, recurrence, find, change };
}

const dates = (result: { data: any }) => (result.data.todos as any[]).map((t) => t.due.date);

describe("overdue and Missed Occurrences", () => {
  test("only the latest missed date is overdue", async () => {
    const { find } = await weekly();

    expect(dates(await find({ due: "overdue" }))).toEqual(["2026-11-28"]);
  });

  test("a read with no range shows the overdue Occurrence and the next one", async () => {
    const { find } = await weekly();

    expect(dates(await find({}))).toEqual(["2026-11-28", "2026-12-05"]);
  });

  test("the Missed status returns the older missed Occurrences in a range", async () => {
    const { find, recurrence } = await weekly();

    const missed = await find({ status: "missed", due: { from: "2026-11-01", to: "2026-11-30" } });

    expect(dates(missed)).toEqual(["2026-11-07", "2026-11-14", "2026-11-21"]);
    expect(missed.data.todos[0]).toMatchObject({ id: `${recurrence}:2026-11-07`, status: "missed", title: "Take vitamins" });
    expect(dates(await find({ status: "missed", due: { from: "2026-11-15", to: "2026-11-22" } }))).toEqual(["2026-11-21"]);
  });

  test("an open range lists every open Occurrence in it, Missed ones included", async () => {
    const { find } = await weekly();

    expect(dates(await find({ due: { from: "2026-11-01", to: "2026-12-12" } }))).toEqual(["2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28", "2026-12-05", "2026-12-12"]);
  });

  test("as days pass an overdue Occurrence becomes Missed once the next date is overdue", async () => {
    const { find } = await weekly();

    vi.setSystemTime(new Date("2026-12-05T09:30:00Z"));

    expect(dates(await find({ due: "overdue" }))).toEqual(["2026-12-05"]);
    expect(dates(await find({ status: "missed", due: { from: "2026-11-25", to: "2026-12-06" } }))).toEqual(["2026-11-28"]);
    expect(dates(await find({}))).toEqual(["2026-12-05", "2026-12-12"]);
  });

  test("Done and Dropped Occurrences are never overdue or Missed", async () => {
    const { find, change } = await weekly();
    await change("2026-11-28", { status: "done" });
    await change("2026-11-14", { status: "dropped" });

    expect(dates(await find({ due: "overdue" }))).toEqual([]);
    expect(dates(await find({}))).toEqual(["2026-12-05"]);
    expect(dates(await find({ status: "missed", due: { from: "2026-11-01", to: "2026-11-30" } }))).toEqual(["2026-11-07", "2026-11-21"]);
  });

  test("a Recurrence that has not started has nothing overdue", async () => {
    const { find } = await weekly({ date: "2026-12-05" });

    expect(dates(await find({ due: "overdue" }))).toEqual([]);
    expect(dates(await find({ status: "missed", due: { from: "2026-01-01", to: "2026-12-31" } }))).toEqual([]);
  });
});
