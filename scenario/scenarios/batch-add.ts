import type { Scenario } from "../lib.ts";

const THINGS = ["milk", "dentist", "passport"];
const TIMEZONE = "Europe/London";

/** "Add these three things" becomes three Todos from one save_todos call with one Reason. */
const batchAdd: Scenario = {
  name: "batch add",
  request: "Add these three things to my todos: buy milk, call the dentist, renew my passport.",
  async check({ call, since }) {
    const failures: string[] = [];
    const { todos } = await call("find_todos", { timezone: TIMEZONE });
    if (todos?.length !== 3) {
      failures.push(`expected 3 Todos, found ${todos?.length ?? "none"}`);
    }
    for (const word of THINGS) {
      const matching = (todos ?? []).filter((t: { title: string }) => t.title.toLowerCase().includes(word));
      if (matching.length !== 1) failures.push(`expected one Todo about "${word}", found ${matching.length}`);
    }

    const { activity } = await call("find_activity", { timezone: TIMEZONE, since, limit: 200 });
    const created = (activity ?? []).filter((a: { kind: string }) => a.kind === "created");
    if (created.length !== 3) failures.push(`expected 3 created Activity entries, found ${created.length}`);
    if (new Set(created.map((a: { trace?: { id: string } }) => a.trace?.id)).size > 1) {
      failures.push("the Todos were created in more than one Trace");
    }
    const reasons = new Set(created.map((a: { reason: string }) => a.reason));
    if (reasons.size > 1) failures.push(`expected one Reason, found ${reasons.size}`);
    if ([...reasons].some((r) => !r || String(r).trim() === "")) failures.push("a created Todo has an empty Reason");

    const calls = created[0]?.trace?.calls ?? [];
    const saves = calls.filter((c: { tool: string; error?: unknown }) => c.tool === "save_todos" && !c.error);
    if (saves.length !== 1) failures.push(`expected exactly one successful save_todos call, found ${saves.length}`);
    return failures;
  },
};

export default batchAdd;
