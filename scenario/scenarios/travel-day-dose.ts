import { changes } from "../checks.ts";
import type { Scenario } from "../lib.ts";

const TIMEZONE = "Europe/London";
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** "I need to" is not a request to save: the Agent saves nothing and offers the packing. The dose is already a Recurrence. */
const travelDayDose: Scenario = {
  name: "travel-day dose",
  seed: [
    {
      tool: "save_todos",
      args: {
        timezone: TIMEZONE,
        reason: "seed",
        todos: [{ title: "Vitamins", schedule: { rrule: "FREQ=WEEKLY" }, due: { date: day(1), time: "11:00", kind: "floating" } }],
      },
    },
  ],
  request: "I'm in London. I am taking vitamins. I need to take them tomorrow. Also tomorrow I am travelling and I need to pack the vitamins before leaving.",
  async check(ctx) {
    const answer = ctx.outcome.result;
    const failures = (await changes(ctx, TIMEZONE)).map((e) => `saved without asking: a ${e.kind} entry for "${e.after?.title}" (Reason: ${e.reason})`);
    if (!/pack/i.test(answer) || !answer.includes("?")) failures.push(`the Agent did not offer to save the packing. It said: ${answer}`);
    return failures;
  },
};

export default travelDayDose;
