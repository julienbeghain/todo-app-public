import { changes, missingReasons } from "../checks.ts";
import type { Scenario } from "../lib.ts";

const TIMEZONE = "Europe/London";
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** The Saturday on or before 14 days ago, where the weekly Recurrence starts. */
const start = () => day(-14 - ((weekday(day(-14)) + 1) % 7));

/** "From next week, Sundays" splits the Schedule: dates before it stay on Saturdays, dates from it are Sundays. */
const sundaysFromNextWeek: Scenario = {
  name: "sundays from next week",
  seed: [
    {
      tool: "save_todos",
      args: {
        timezone: TIMEZONE,
        reason: "seed",
        todos: [{ title: "Take vitamins", schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA" }, due: { date: start(), time: "09:00", kind: "floating" } }],
      },
    },
  ],
  request: "I'm in London. From next week, my vitamins go on Sundays instead of Saturdays.",
  async check(ctx) {
    const failures: string[] = [];
    const { todos } = await ctx.call("find_todos", { timezone: TIMEZONE, due: { from: day(-30), to: day(60) } });
    const found: { original_date: string; recurrence_id: string }[] = (todos ?? []).filter((t: { title: string }) => t.title.toLowerCase().includes("vitamins"));
    const recurrences = new Set(found.map((t) => t.recurrence_id));
    if (recurrences.size !== 1) return [`expected the Occurrences of one Recurrence, found ${recurrences.size}`];
    const { todos: [recurrence] } = await ctx.call("find_todos", { timezone: TIMEZONE, ids: [...recurrences] });
    const schedules: { from: string; rrule: string }[] = recurrence?.schedules ?? [];
    if (schedules.length !== 2) failures.push(`expected 2 Schedules, found ${schedules.length}`);
    const from = schedules[1]?.from;
    if (from === undefined || from < day(1) || from > day(14)) failures.push(`expected the split within the next two weeks, it starts ${from}`);
    for (const { original_date: date } of found) {
      const expected = from !== undefined && date >= from ? 0 : 6;
      if (weekday(date) !== expected) failures.push(`${date} should be a ${expected === 0 ? "Sunday" : "Saturday"}`);
    }
    failures.push(...missingReasons(await changes(ctx, TIMEZONE, "updated")));
    return failures;
  },
};

export default sundaysFromNextWeek;
