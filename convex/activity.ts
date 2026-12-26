import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { ownerQuery } from "./owner";
import { findStored, parseOccurrenceId } from "./recurrence";
import { formatInstant, parseInstant, shownIn } from "./time";
import { TRACE_CALLS_PER_ENTRY, TRACE_CALLS_PER_RESULT, TRACE_GAP_MINUTES } from "./traceLimits";

export type Change = Omit<Doc<"activity">, "_id" | "_creationTime" | "at">;

/**
 * The change recorder. Every mutation that changes a Todo calls it in the same
 * transaction as the change, so a Todo never changes without an Activity entry.
 * The actor is an input: the Agent today, the owner for Corrections later.
 */
export async function recordChange(ctx: MutationCtx, change: Change): Promise<void> {
  await ctx.db.insert("activity", { ...change, at: Date.now() });
}

type TraceView = {
  /** The id of the Trace's first call. */
  id: Id<"traceCalls">;
  clientId: string;
  startedAt: string;
  calls: { tool: string; input: unknown; result?: unknown; error?: unknown; unfinished?: true; at: string }[];
  callsLeftOut: number;
};

/**
 * Activity entries newest first, each with its Trace: the latest calls of its Claude client's Trace up to and including
 * the call that made the change, at most TRACE_CALLS_PER_ENTRY, and how many earlier calls of that Trace were left out.
 * The whole answer shows at most TRACE_CALLS_PER_RESULT calls: once they are used, older entries show none.
 */
export const find = ownerQuery({
  args: { todoId: v.optional(v.string()), since: v.optional(v.string()), limit: v.number(), timezone: v.string() },
  handler: async (ctx, { todoId, since, limit, timezone }) => {
    const sinceMs = since === undefined ? undefined : parseInstant(since);
    if (since !== undefined && sinceMs === undefined) throw new ConvexError({ code: "INVALID_SINCE" });
    if (limit < 1 || limit > 200) throw new ConvexError({ code: "INVALID_LIMIT" });
    const shown = (ms: number) => formatInstant(ms, timezone);
    const from = sinceMs ?? 0;
    let entries: Doc<"activity">[];
    if (todoId === undefined) {
      entries = await ctx.db
        .query("activity")
        .withIndex("by_at", (q) => q.gte("at", from))
        .order("desc")
        .take(limit);
    } else {
      entries = await historyOf(ctx, todoId, from, limit);
    }
    const out = [];
    let budget = TRACE_CALLS_PER_RESULT;
    const traceUpTo = traceReader(ctx);
    for (const entry of entries) {
      let trace: TraceView | null = null;
      // Every Agent change names its call; an owner's Correction has none, and so no Trace.
      const upTo = entry.call === undefined ? [] : await traceUpTo(entry.call);
      if (upTo.length > 0) {
        const calls = upTo.slice(Math.max(0, upTo.length - Math.min(TRACE_CALLS_PER_ENTRY, budget)));
        budget -= calls.length;
        trace = {
          id: upTo[0]._id,
          clientId: upTo[0].client,
          startedAt: shown(upTo[0].at),
          calls: calls.map((c) => ({
            tool: c.tool,
            input: c.input,
            result: c.result,
            error: c.error,
            // A call that started but has no result or error yet: still running, or its Trace update failed.
            ...(c.result === undefined && c.error === undefined && { unfinished: true as const }),
            at: shown(c.at),
          })),
          callsLeftOut: upTo.length - calls.length,
        };
      }
      out.push({
        id: entry._id,
        todoId: entry.todo,
        actor: entry.actor,
        kind: entry.kind,
        before: entry.before && shownIn(entry.before, timezone),
        after: entry.after && shownIn(entry.after, timezone),
        reason: entry.reason,
        at: shown(entry.at),
        trace,
      });
    }
    return out;
  },
});

/**
 * The Activity of one id, newest first. A row keeps its history when its id changes: a Todo that became an Occurrence,
 * and an Occurrence kept as a Todo, are logged under both ids. So an Occurrence id also reads the entries of its stored
 * row's id, and each entry's `before` and `after` ids lead to the other id, up to the change that made the switch.
 */
async function historyOf(ctx: QueryCtx, todoId: string, from: number, limit: number) {
  const under = (id: string) =>
    ctx.db.query("activity").withIndex("by_todo", (q) => q.eq("todo", id).gte("at", from)).order("desc").take(limit);
  const found = new Map<string, Doc<"activity">>();
  const add = (entries: Doc<"activity">[]) => entries.forEach((entry) => found.set(entry._id, entry));
  const own = await under(todoId);
  add(own);
  const parsed = parseOccurrenceId(todoId);
  const recurrence = parsed && ctx.db.normalizeId("recurrences", parsed.recurrence);
  const row = recurrence ? await findStored(ctx, recurrence, parsed.date) : null;
  if (row) add(await under(row._id));
  const switched = new Map<string, number>();
  for (const entry of [...found.values()]) {
    for (const id of [(entry.before as { id?: string } | undefined)?.id, (entry.after as { id?: string } | undefined)?.id]) {
      if (id !== undefined && id !== todoId && id !== row?._id) switched.set(id, Math.max(switched.get(id) ?? 0, entry.at));
    }
  }
  for (const [id, until] of switched) add((await under(id)).filter((entry) => entry.at <= until));
  return [...found.values()].sort((a, b) => b.at - a.at || (a._creationTime < b._creationTime ? 1 : -1)).slice(0, limit);
}

const TRACE_GAP = TRACE_GAP_MINUTES * 60_000;

/**
 * Reads the Trace of a call, up to and including it, oldest first: the calls of its Claude client before it, back to
 * the first gap over TRACE_GAP. Calls are ordered by start time, then by when they were written. One Trace is read
 * once per answer: a later entry whose call is in a Trace already read takes its part of it.
 */
function traceReader(ctx: QueryCtx) {
  const read = new Map<Id<"traceCalls">, { trace: Doc<"traceCalls">[]; index: number }>();
  return async (callId: Id<"traceCalls">): Promise<Doc<"traceCalls">[]> => {
    const known = read.get(callId);
    if (known) return known.trace.slice(0, known.index + 1);
    const made = await ctx.db.get(callId);
    if (made === null) return [];
    const trace = [made];
    const earlier = ctx.db
      .query("traceCalls")
      .withIndex("by_client", (q) => q.eq("client", made.client).lte("at", made.at))
      .order("desc");
    for await (const call of earlier) {
      // Skip the call itself, and the calls written after it in the same millisecond.
      if (call.at === made.at && call._creationTime >= made._creationTime) continue;
      if (trace.at(-1)!.at - call.at > TRACE_GAP) break;
      trace.push(call);
    }
    trace.reverse();
    trace.forEach((call, index) => read.set(call._id, { trace, index }));
    return trace;
  };
}
