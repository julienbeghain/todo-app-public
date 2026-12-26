import { changes, missingReasons } from "../checks.ts";
import type { Scenario } from "../lib.ts";

const TIMEZONE = "Europe/London";

/** A partial update: moving a deadline's date changes the date only, and keeps its hour, anchor and notes. */
const moveDeadline: Scenario = {
  name: "move deadline",
  seed: [
    {
      tool: "save_todos",
      args: {
        timezone: TIMEZONE,
        reason: "seed",
        todos: [
          {
            title: "Submit the tax return",
            notes: "Use the 2025-26 forms",
            due: { date: "2026-12-10", time: "12:00", kind: "zoned", zone: TIMEZONE },
          },
        ],
      },
    },
  ],
  request: "I'm in London. Move the deadline for submitting my tax return to 15 December 2026. The time stays the same.",
  async check(ctx) {
    const failures: string[] = [];
    const { todos } = await ctx.call("find_todos", { timezone: TIMEZONE });
    if (todos?.length !== 1) return [`expected 1 Todo, found ${todos?.length}`];
    const [todo] = todos;
    if (todo.due?.date !== "2026-12-15" || todo.due?.time !== "12:00" || todo.due?.anchor_zone !== TIMEZONE) {
      failures.push(`expected 2026-12-15 12:00 anchored in ${TIMEZONE}, found ${JSON.stringify(todo.due)}`);
    }
    if (todo.notes !== "Use the 2025-26 forms") failures.push(`the notes changed: ${JSON.stringify(todo.notes)}`);
    const entries = await changes(ctx, TIMEZONE);
    if (entries.length !== 1 || entries[0].kind !== "updated") failures.push(`expected one updated entry, found ${entries.map((e) => e.kind).join(", ")}`);
    failures.push(...missingReasons(entries));
    if (entries[0]?.before?.due?.date !== "2026-12-10") failures.push("Activity does not keep the earlier date");
    return failures;
  },
};

export default moveDeadline;
