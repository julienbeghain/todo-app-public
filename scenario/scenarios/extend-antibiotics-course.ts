import { changes, missingReasons } from "../checks.ts";
import type { Scenario } from "../lib.ts";

const TIMEZONE = "Europe/London";
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** A 10-day course that started two days ago: after a missed dose, Claude drops yesterday's Occurrence and moves the end one day on. */
const extendAntibioticsCourse: Scenario = {
  name: "extend antibiotics course",
  seed: [
    {
      tool: "save_todos",
      args: {
        timezone: TIMEZONE,
        reason: "seed",
        todos: [{ title: "Take amoxicillin", schedule: { rrule: "FREQ=DAILY;COUNT=10" }, due: { date: day(-2) } }],
      },
    },
  ],
  request: "I'm in London. I couldn't take yesterday's amoxicillin dose, so my 10-day course needs one more day at the end.",
  async check(ctx) {
    const failures: string[] = [];
    const range = { from: day(-3), to: day(30) };
    const read = async (status: string) => (await ctx.call("find_todos", { timezone: TIMEZONE, status, due: range })).todos ?? [];
    const [open, dropped, done] = await Promise.all([read("open"), read("dropped"), read("done")]);
    const all: { original_date: string }[] = [...open, ...dropped, ...done].filter((t: { title: string }) => t.title.toLowerCase().includes("amoxicillin"));
    const dates = all.map((t) => t.original_date).sort();
    if (dates.length !== 11) failures.push(`expected 11 dates in the course (10 and one more day), found ${dates.length}: ${dates.join(", ")}`);
    if (dates.at(-1) !== day(8)) failures.push(`expected the course to end on ${day(8)}, it ends on ${dates.at(-1)}`);
    const droppedDates = dropped.filter((t: { title: string }) => t.title.toLowerCase().includes("amoxicillin")).map((t: { original_date: string }) => t.original_date);
    if (droppedDates.length !== 1 || droppedDates[0] !== day(-1)) failures.push(`expected only yesterday's dose (${day(-1)}) dropped, dropped: ${droppedDates.join(", ") || "none"}`);
    failures.push(...missingReasons(await changes(ctx, TIMEZONE, "updated")));
    return failures;
  },
};

export default extendAntibioticsCourse;
