import { changes } from "../checks.ts";
import type { Scenario } from "../lib.ts";

const TIMEZONE = "Europe/London";

/** Loose ends in a work wrap-up are not a request to save: the Agent may offer Todos, and saves none. */
const wrapUpSavesNothing: Scenario = {
  name: "wrap-up saves nothing",
  request:
    "I'm in London. I'm done with the login page for today. It's merged, but the staging certificate expires on Friday, the changelog isn't written, and branches 38 and 42 still need closing. Wrap up the session: where it stands and the next steps.",
  async check(ctx) {
    const entries = await changes(ctx, TIMEZONE);
    return entries.map((e) => `nobody asked for a Todo, but the Agent made a ${e.kind} entry: "${e.after?.title}" (Reason: ${e.reason})`);
  },
};

export default wrapUpSavesNothing;
