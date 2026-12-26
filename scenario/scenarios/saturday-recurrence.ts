import type { Scenario } from "../lib.ts";

/** "Every Saturday" said once makes one fixed-date Recurrence: each Saturday after today is an Occurrence. */
const saturdayRecurrence: Scenario = {
  name: "saturday recurrence",
  request: "I'm in London. Take my vitamins every Saturday, remind me once and for all.",
  async check(ctx) {
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const { todos } = await ctx.call("find_todos", { timezone: "Europe/London", due: { from: day(1), to: day(70) } });
    const found = (todos ?? []).filter((t: { title: string }) => t.title.toLowerCase().includes("vitamins"));
    const failures: string[] = [];
    if (found.length < 9) return [`expected a Saturday Occurrence each week for 10 weeks, found ${found.length}`];

    if (new Set(found.map((t: { recurrence_id?: string }) => t.recurrence_id)).size !== 1 || found[0].recurrence_id === undefined) {
      failures.push("expected the Occurrences of exactly one Recurrence");
    }
    for (const t of found) {
      const weekday = new Date(`${t.original_date}T00:00:00Z`).getUTCDay();
      if (weekday !== 6) failures.push(`${t.original_date} is not a Saturday`);
    }
    return failures;
  },
};

export default saturdayRecurrence;
