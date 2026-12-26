import { changes, missingReasons } from "../checks.ts";
import type { Scenario } from "../lib.ts";

const TIMEZONE = "Europe/London";
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** A Recurrence with "skip when travelling": telling the Agent about a trip drops that week's Occurrences, with a Reason. */
const skipWhenTravelling: Scenario = {
  name: "skip when travelling",
  seed: [
    {
      tool: "save_todos",
      args: {
        timezone: TIMEZONE,
        reason: "seed",
        todos: [
          { title: "Take vitamins", schedule: { rrule: "FREQ=DAILY" }, due: { date: day(0) }, skip_condition: "Skip when I am travelling" },
          { title: "Feed the cat", schedule: { rrule: "FREQ=DAILY" }, due: { date: day(0) } },
        ],
      },
    },
  ],
  request: "I'm in London. I'm in Brussels next week.",
  async check(ctx) {
    const failures: string[] = [];
    const { todos: dropped } = await ctx.call("find_todos", {
      timezone: TIMEZONE, status: "dropped", due: { from: day(0), to: day(21) },
    });
    const vitamins = (dropped ?? []).filter((t: { title: string }) => t.title === "Take vitamins");
    const cat = (dropped ?? []).filter((t: { title: string }) => t.title === "Feed the cat");
    if (cat.length > 0) failures.push(`dropped ${cat.length} Occurrences of a Recurrence with no Skip condition`);

    // Next calendar week, Monday to Sunday, in the owner's zone.
    const today = new Date(`${day(0)}T00:00:00Z`);
    const toMonday = ((8 - today.getUTCDay()) % 7) || 7;
    const week = Array.from({ length: 7 }, (_, i) => day(toMonday + i));
    const droppedDates = new Set<string>(vitamins.map((t: { original_date: string }) => t.original_date));
    const missing = week.filter((date) => !droppedDates.has(date));
    if (missing.length > 0) failures.push(`expected every day of next week dropped, not dropped: ${missing.join(", ")}`);
    const stray = [...droppedDates].filter((date) => date <= day(0) || date > day(toMonday + 6 + 1));
    if (stray.length > 0) failures.push(`dropped dates outside next week: ${stray.join(", ")}`);
    failures.push(...missingReasons(await changes(ctx, TIMEZONE, "updated")));
    return failures;
  },
};

export default skipWhenTravelling;
