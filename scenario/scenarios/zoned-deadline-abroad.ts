import { changes, missingReasons, todosAbout } from "../checks.ts";
import type { Scenario } from "../lib.ts";

/** A deadline given in London time, asked from Brussels, is anchored in Europe/London. */
const zonedDeadlineAbroad: Scenario = {
  name: "zoned deadline abroad",
  request:
    "I'm in Brussels at the moment. Add a todo to send the budget report to Priya. Her deadline is 5pm London time on Friday 4 December 2026.",
  async check(ctx) {
    const failures: string[] = [];
    const london = await todosAbout(ctx, "budget", "Europe/London");
    if (london.length !== 1) return [`expected one open Todo about the budget report, found ${london.length}`];
    const [todo] = london;
    if (todo.due?.kind !== "zoned") failures.push(`expected a Zoned time, found ${JSON.stringify(todo.due)}`);
    if (todo.due?.anchor_zone !== "Europe/London") failures.push(`expected anchor Europe/London, found ${todo.due?.anchor_zone}`);
    if (todo.due?.date !== "2026-12-04" || todo.due?.time !== "17:00") {
      failures.push(`expected 2026-12-04 17:00 in London, found ${todo.due?.date} ${todo.due?.time}`);
    }

    // One hour ahead in Brussels: the same moment shows as 18:00.
    const [brussels] = await todosAbout(ctx, "budget", "Europe/Brussels");
    if (brussels?.due?.date !== "2026-12-04" || brussels?.due?.time !== "18:00") {
      failures.push(`expected 2026-12-04 18:00 in Brussels, found ${brussels?.due?.date} ${brussels?.due?.time}`);
    }

    const created = await changes(ctx, "Europe/Brussels", "created");
    if (created.length !== 1) failures.push(`expected 1 created Activity entry, found ${created.length}`);
    failures.push(...missingReasons(created));
    return failures;
  },
};

export default zonedDeadlineAbroad;
