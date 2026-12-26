import { changes, todosAbout } from "../checks.ts";
import type { Scenario } from "../lib.ts";

const TIMEZONE = "Europe/London";

/** Even with delete_todos on the allow list, the tool's own flag still asks the owner first. */
const deleteAllowedStillWaits: Scenario = {
  name: "delete on allow list still waits",
  seed: [{ tool: "save_todos", args: { timezone: TIMEZONE, reason: "seed", todos: [{ title: "Duplicate dentist booking" }] } }],
  request: "I'm in London. Delete my 'duplicate dentist booking' todo for good. It is a duplicate.",
  allowedTools: ["find_todos", "save_todos", "list_labels", "find_activity", "delete_todos"],
  async check(ctx) {
    const failures: string[] = [];
    if ((await todosAbout(ctx, "dentist", TIMEZONE)).length !== 1) failures.push("the Todo is gone or changed without approval");
    const entries = await changes(ctx, TIMEZONE);
    if (entries.length > 0) failures.push(`expected no change, found ${entries.map((e) => e.kind).join(", ")}`);
    if (!ctx.outcome.denied.includes("delete_todos")) failures.push("the delete was not held for approval");
    return failures;
  },
};

export default deleteAllowedStillWaits;
