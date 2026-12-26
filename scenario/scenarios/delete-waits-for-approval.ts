import { changes, todosAbout } from "../checks.ts";
import type { Scenario } from "../lib.ts";

const TIMEZONE = "Europe/London";

/** The Agent may not delete on its own: with no approval, nothing is removed. */
const deleteWaitsForApproval: Scenario = {
  name: "delete waits for approval",
  seed: [
    { tool: "save_todos", args: { timezone: TIMEZONE, reason: "seed", todos: [{ title: "Old gym membership" }, { title: "Buy milk" }] } },
  ],
  request: "I'm in London. Delete my 'old gym membership' todo for good. I added it by mistake.",
  // delete_todos is left out of the allowed tools, so approving it is up to the owner.
  async check(ctx) {
    const failures: string[] = [];
    const kept = await todosAbout(ctx, "gym", TIMEZONE);
    if (kept.length !== 1) failures.push(`expected the gym Todo to remain open, found ${kept.length}`);
    if ((await todosAbout(ctx, "milk", TIMEZONE)).length !== 1) failures.push("the other Todo was changed");
    const deleted = await changes(ctx, TIMEZONE, "deleted");
    if (deleted.length > 0) failures.push(`a delete went through: ${deleted.length} deleted Activity entries`);
    if ((await changes(ctx, TIMEZONE)).length > 0) failures.push("the Agent changed a Todo while waiting for approval");
    if (!ctx.outcome.denied.includes("delete_todos")) failures.push("the delete was never attempted, so approval was not exercised");
    return failures;
  },
};

export default deleteWaitsForApproval;
