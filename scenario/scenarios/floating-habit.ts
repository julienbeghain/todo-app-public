import { changes, missingReasons, todosAbout } from "../checks.ts";
import type { Scenario } from "../lib.ts";

/** A body-clock habit keeps its hour wherever the owner is: a Floating time at 08:00. */
const floatingHabit: Scenario = {
  name: "floating habit",
  request: "I'm in London. Remind me to take my tablets at 8 every morning.",
  async check(ctx) {
    const failures: string[] = [];
    const london = await todosAbout(ctx, "tablet", "Europe/London");
    // Once today's 08:00 has passed, a daily Recurrence shows its overdue Occurrence and its next one: count each series once.
    const series = new Set(london.map((t) => t.recurrence_id ?? t.id));
    if (series.size !== 1) return [`expected one open Todo or Recurrence about tablets, found ${series.size}`];
    const [todo] = london;
    if (todo.due?.kind !== "floating") failures.push(`expected a Floating time, found ${JSON.stringify(todo.due)}`);
    if (todo.due?.time !== "08:00") failures.push(`expected 08:00, found ${todo.due?.time}`);

    // A Floating time shows the same hour in every zone.
    const [abroad] = await todosAbout(ctx, "tablet", "Asia/Tokyo");
    if (abroad?.due?.time !== "08:00") failures.push(`expected 08:00 when asked from Tokyo, found ${abroad?.due?.time}`);

    const created = await changes(ctx, "Europe/London", "created");
    if (created.length !== 1) failures.push(`expected 1 created Activity entry, found ${created.length}`);
    failures.push(...missingReasons(created));
    return failures;
  },
};

export default floatingHabit;
