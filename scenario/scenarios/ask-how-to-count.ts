import { changes } from "../checks.ts";
import type { Scenario } from "../lib.ts";

/**
 * "Every week" alone does not say how to count: Claude asks whether to count from fixed dates or from the last Done, and saves nothing yet.
 * A question need not end in "?": "First I need to know how 'every week' should work: 1. … 2. …" asks too.
 */
const askHowToCount: Scenario = {
  name: "ask how to count",
  request: "I'm in London. Water the plants every week.",
  async check(ctx) {
    const failures: string[] = [];
    const entries = await changes(ctx, "Europe/London");
    if (entries.length > 0) failures.push(`expected nothing saved before the owner answers, found ${entries.map((e) => e.kind).join(", ")}`);
    const mentionsDone = /\b(done|watered|last time|after you)\b/i.test(ctx.outcome.result);
    const mentionsFixed = /\b(fixed|same (day|weekday)|every (mon|tues|wednes|thurs|fri|satur|sun)day|calendar|set day)/i.test(ctx.outcome.result);
    if (!mentionsDone || !mentionsFixed) failures.push(`the question does not offer both ways of counting: ${ctx.outcome.result.slice(0, 300)}`);
    return failures;
  },
};

export default askHowToCount;
