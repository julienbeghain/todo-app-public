import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const actor = v.union(v.literal("agent"), v.literal("owner"));
export const changeKind = v.union(v.literal("created"), v.literal("updated"), v.literal("deleted"));

export const status = v.union(v.literal("open"), v.literal("done"), v.literal("dropped"));

/** A due date as entered: a Zoned time carries its anchor zone, a Floating time none, a date alone no time. */
export const due = v.object({
  date: v.string(),
  time: v.optional(v.string()),
  kind: v.optional(v.union(v.literal("zoned"), v.literal("floating"))),
  zone: v.optional(v.string()),
});

/** Every field of a Todo: the one list the table, saves and Activity values are built from. */
export const todo = v.object({
  title: v.string(),
  status,
  notes: v.optional(v.string()),
  source: v.optional(v.string()),
  due: v.optional(due),
  // Label names as first created, so "work" saved while "Work" exists is stored as "Work".
  labels: v.optional(v.array(v.string())),
});

/** What a Schedule leaves out: set dates, calendar patterns (RRULE lines), and the public holidays of a region. */
export const leftOut = {
  except_dates: v.optional(v.array(v.string())),
  except_patterns: v.optional(v.array(v.string())),
  holiday_region: v.optional(v.string()),
};

/** How a Schedule counts: from fixed dates, or from the date the last Occurrence was Done. A Schedule saved before this existed has fixed dates. */
export const countsFrom = v.union(v.literal("fixed_dates"), v.literal("last_done"));

/**
 * One Schedule of a Recurrence: its RRULE (full RFC 5545 text, the end included), what it leaves out,
 * and the date it starts from. It covers the dates from `from` until the next Schedule in the list starts.
 */
export const schedule = v.object({ from: v.string(), rrule: v.string(), counts_from: v.optional(countsFrom), ...leftOut });

/**
 * A Recurrence: the Todo shape without a Status, the first date as its due, its Schedules in order, and its
 * Skip condition if it has one: a fact about the owner's life, in the owner's words, that the Agent judges (ADR-0006).
 */
export const recurrence = todo.omit("status", "due").extend({ due, schedules: v.array(schedule), skipCondition: v.optional(v.string()) });

/** A Recurrence's value in Activity, as the tools return it: its id and its fields. */
export const recurrenceValue = recurrence.extend({ id: v.string() });

/**
 * A Todo's value in Activity, as the tools return it: its id and its fields. An Occurrence's value
 * carries its Occurrence id and the two parts of it.
 */
export const todoValue = todo.extend({
  id: v.string(),
  recurrenceId: v.optional(v.id("recurrences")),
  originalDate: v.optional(v.string()),
  // An Occurrence shows the Skip condition of its Recurrence.
  skipCondition: v.optional(v.string()),
});

/**
 * The todos table holds Todos and stored Occurrences. A stored Occurrence is a Todo row linked to its
 * Recurrence and original date; it keeps only the fields changed on it (its Status, and notes or due if
 * changed), so its `title` is absent and every other field comes from its Recurrence when it is shown.
 */
export const todoRow = todo.omit("title").extend({
  title: v.optional(v.string()),
  recurrence: v.optional(v.id("recurrences")),
  originalDate: v.optional(v.string()),
  // The owner's date of the Done, kept on a stored Occurrence of a Schedule counted from Done: the next one counts from it.
  doneOn: v.optional(v.string()),
});

export default defineSchema({
  // Convex has no unique index: `storeOccurrence` (recurrence.ts) checks before it inserts, so a Recurrence and date have one row.
  todos: defineTable(todoRow).index("by_recurrence_date", ["recurrence", "originalDate"]),
  // Occurrences are worked out from the Schedules on read and never stored ahead (ADR-0005).
  recurrences: defineTable(recurrence),
  // Slice 1 has no way to rename or delete a Label.
  labels: defineTable({ name: v.string(), key: v.string() }).index("by_key", ["key"]),
  // One entry per changed Todo, Occurrence or Recurrence. `todo` is the Todo id, the Occurrence id or the Recurrence id; it may name a Todo that no longer exists.
  // `call` is empty for a change that no tool call made (the owner's Corrections).
  activity: defineTable({
    todo: v.string(),
    actor,
    kind: changeKind,
    before: v.optional(v.union(todoValue, recurrenceValue)),
    after: v.optional(v.union(todoValue, recurrenceValue)),
    reason: v.string(),
    // The tool call that made the change; the calls of its Trace up to this one show what led to it.
    call: v.optional(v.id("traceCalls")),
    at: v.number(),
  })
    .index("by_at", ["at"])
    .index("by_todo", ["todo", "at"]),
  // One tool call of a Claude client (the token's OAuth client id), written when it starts with its time, and given its result
  // or error when it ends. Traces are not stored: a read groups one client's calls with no gap over TRACE_GAP_MINUTES (ADR-0007).
  traceCalls: defineTable({
    client: v.string(),
    tool: v.string(),
    input: v.any(),
    result: v.optional(v.any()),
    error: v.optional(v.any()),
    at: v.number(),
  }).index("by_client", ["client", "at"]),
});
