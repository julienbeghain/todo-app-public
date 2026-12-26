import { changes, missingReasons } from "../checks.ts";
import type { Scenario } from "../lib.ts";

const TIMEZONE = "Europe/London";

/** Clearing a field: "no deadline after all" removes the due date and keeps the Todo open, with its notes. */
const noDeadline: Scenario = {
  name: "no deadline",
  seed: [
    {
      tool: "save_todos",
      args: {
        timezone: TIMEZONE,
        reason: "seed",
        todos: [
          {
            title: "Send the invoice to Acme",
            notes: "Use the November hours",
            due: { date: "2026-12-04", time: "17:00", kind: "zoned", zone: TIMEZONE },
          },
        ],
      },
    },
  ],
  request: "I'm in London. Acme says there's no deadline for the invoice after all.",
  async check(ctx) {
    const failures: string[] = [];
    const { todos } = await ctx.call("find_todos", { timezone: TIMEZONE });
    if (todos?.length !== 1) return [`expected 1 open Todo, found ${todos?.length}`];
    const [todo] = todos;
    if (todo.due !== undefined) failures.push(`the due date is still set: ${JSON.stringify(todo.due)}`);
    if (todo.notes !== "Use the November hours") failures.push(`the notes changed: ${JSON.stringify(todo.notes)}`);
    const entries = await changes(ctx, TIMEZONE);
    if (entries.length !== 1 || entries[0].kind !== "updated") failures.push(`expected one updated entry, found ${entries.map((e) => e.kind).join(", ")}`);
    failures.push(...missingReasons(entries));
    if (entries[0]?.before?.due?.date !== "2026-12-04") failures.push("Activity does not keep the earlier due date");
    return failures;
  },
};

export default noDeadline;
