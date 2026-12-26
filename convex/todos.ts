import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { recordChange, type Change } from "./activity";
import { ownerMutation, ownerQuery } from "./owner";
import {
  checkSchedule, countsFromDone, findRecurrences, findStored, givesDate, occurrenceId, overlay, parseOccurrenceId, presentRecurrence, readOccurrences,
  storeOccurrence, todayIn,
  type Counting, type OccurrenceChange,
} from "./recurrence";
import type { LeftOut } from "./leftOut";
import { actor, countsFrom, leftOut, status, todo } from "./schema";
import { checkDue, isCalendarDate, isValidTimeZone, matchesDueFilter, shownIn } from "./time";

/** Where a change comes from: the tool call that made it, which leads to its Trace. Empty for an owner's Correction. */
const origin = { call: v.optional(v.id("traceCalls")) };

/** A due date as the Agent enters it; `save` checks it, so `kind` is any text here. */
const dueInput = v.object({
  date: v.string(),
  time: v.optional(v.string()),
  kind: v.optional(v.string()),
  zone: v.optional(v.string()),
});

/** A field the Agent can clear: `null` removes it from the Todo. */
const clearable = <T extends Parameters<typeof v.union>[0]>(validator: T) => v.optional(v.union(validator, v.null()));

/**
 * An entry with an `id` updates the Todo, changing only the fields it carries; `null` clears an optional field.
 * An entry without one creates a Todo, where `null` is the same as leaving the field out.
 */
const entry = todo.partial().omit("notes", "source", "due").extend({
  id: v.optional(v.string()),
  // An entry with a `schedule` creates a Recurrence: its title and due date (the first date) are the Todo shape.
  // On a Recurrence id, `from` splits the Schedule from that date; without it the current Schedule is replaced (its end changes).
  schedule: v.optional(v.object({ from: v.optional(v.string()), rrule: v.string(), counts_from: v.optional(countsFrom), ...leftOut })),
  notes: clearable(v.string()),
  source: clearable(v.string()),
  due: clearable(dueInput),
  // The Skip condition of a Recurrence: set when it is created, or by its id; `null` clears it.
  skipCondition: clearable(v.string()),
});

/**
 * Creates and updates every entry in one transaction. One invalid entry or unknown id
 * throws, so nothing is written.
 */
export const save = ownerMutation({
  args: { actor, reason: v.string(), ...origin, timezone: v.string(), todos: v.array(entry) },
  handler: async (ctx, { todos, timezone, ...change }) => {
    const saved: { due?: Doc<"todos">["due"] }[] = [];
    for (const [index, { id, schedule, ...input }] of todos.entries()) {
      const { due: dueEntered, ...rest } = input;
      const fields: typeof rest & { due?: Doc<"todos">["due"] | null } = rest;
      if (dueEntered === null) fields.due = null;
      else if (dueEntered !== undefined) {
        const checked = checkDue(dueEntered, timezone);
        if ("problem" in checked) throw new ConvexError({ code: "INVALID_DUE", index, problem: checked.problem });
        fields.due = checked.due;
      }
      if (fields.title !== undefined && fields.title.trim() === "") {
        throw new ConvexError({ code: "INVALID_TODO", index, field: "title" });
      }
      if (fields.labels !== undefined) {
        if (fields.labels.some((name) => labelKey(name) === "")) {
          throw new ConvexError({ code: "INVALID_TODO", index, field: "labels" });
        }
        fields.labels = await resolveLabels(ctx, fields.labels);
      }
      if (fields.skipCondition !== undefined && schedule === undefined && !(id !== undefined && ctx.db.normalizeId("recurrences", id))) {
        throw new ConvexError({ code: "INVALID_TODO", index, field: "skip_condition", problem: SKIP_CONDITION_ONLY_ON_RECURRENCE });
      }
      if (fields.skipCondition === "" || (typeof fields.skipCondition === "string" && fields.skipCondition.trim() === "")) {
        throw new ConvexError({ code: "INVALID_TODO", index, field: "skip_condition", problem: "A Skip condition cannot be empty. Send null to clear it." });
      }
      const toEdit = id === undefined ? null : ctx.db.normalizeId("recurrences", id);
      if (schedule !== undefined && toEdit !== null) {
        saved.push(await saveRecurrence(ctx, change, index, toEdit, fields, timezone, schedule));
        continue;
      }
      if (schedule?.from !== undefined) {
        throw new ConvexError({ code: "INVALID_SCHEDULE", index, problem: "`schedule.from` splits the Schedule of an existing Recurrence: save it on a Recurrence id." });
      }
      if (schedule !== undefined && id !== undefined && isTodoId(ctx, id)) {
        saved.push(await turnIntoRecurrence(ctx, change, index, id, schedule, fields));
        continue;
      }
      if (schedule !== undefined) {
        if (id !== undefined || fields.status === "done" || fields.status === "dropped") {
          throw new ConvexError({ code: "INVALID_SCHEDULE", index, problem: "`schedule` creates a Recurrence: leave out `id` and `status`." });
        }
        if (fields.title === undefined) throw new ConvexError({ code: "INVALID_TODO", index, field: "title" });
        if (!fields.due) throw new ConvexError({ code: "INVALID_TODO", index, field: "due" });
        const checkedSchedule = checkSchedule(schedule, fields.due);
        if ("problem" in checkedSchedule) {
          throw new ConvexError({ code: "INVALID_SCHEDULE", index, problem: checkedSchedule.problem });
        }
        const { status: ignored, due: first, ...shape } = fields;
        void ignored;
        const inserted = Object.fromEntries(Object.entries(shape).filter(([, value]) => value != null));
        const recurrenceId = await ctx.db.insert("recurrences", {
          ...inserted,
          title: fields.title,
          due: first,
          schedules: [{ from: first.date, ...checkedSchedule.schedule }],
        });
        const created = presentRecurrence((await ctx.db.get(recurrenceId))!);
        saved.push(created);
        await recordChange(ctx, { ...change, todo: recurrenceId, kind: "created", after: created });
        continue;
      }
      const occurrence = id === undefined ? undefined : parseOccurrenceId(id);
      if (occurrence) {
        saved.push(await saveOccurrence(ctx, change, index, id!, occurrence, fields, timezone));
        continue;
      }
      if (toEdit !== null) {
        saved.push(await saveRecurrence(ctx, change, index, toEdit, fields, timezone));
        continue;
      }
      if (id === undefined) {
        if (fields.title === undefined) {
          throw new ConvexError({ code: "INVALID_TODO", index, field: "title" });
        }
        // A cleared field (null) and a field left out are both absent from a new Todo.
        const inserted = Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null));
        const todoId = await ctx.db.insert("todos", { status: "open", ...inserted, title: fields.title });
        const doc = (await ctx.db.get(todoId))!;
        saved.push(present(doc));
        await recordChange(ctx, { ...change, todo: todoId, kind: "created", after: present(doc) });
        continue;
      }
      const todoId = ctx.db.normalizeId("todos", id);
      const found = todoId === null ? null : await ctx.db.get(todoId);
      const before = found !== null && isTodo(found) ? found : null;
      if (todoId === null || before === null) {
        throw new ConvexError({ code: "UNKNOWN_TODO", index, id });
      }
      const changed = Object.entries(fields).filter(
        ([key, value]) => value !== undefined && !sameValue(key, value, before[key as keyof typeof before]),
      );
      if (changed.length === 0) {
        saved.push(present(before)); // nothing differs: no patch and no Activity entry
        continue;
      }
      // Convex removes a field patched to undefined, so a cleared field (null) is written as undefined.
      await ctx.db.patch(todoId, Object.fromEntries(changed.map(([key, value]) => [key, value ?? undefined])));
      const doc = (await ctx.db.get(todoId))!;
      saved.push(present(doc));
      await recordChange(ctx, {
        ...change,
        todo: todoId,
        kind: "updated",
        before: present(before),
        after: present(doc),
      });
    }
    return saved.map((item) => shownIn(item, timezone));
  },
});

const SKIP_CONDITION_ONLY_ON_RECURRENCE = "A Skip condition belongs to a Recurrence: it is set with a `schedule`, or on a Recurrence id.";

/**
 * Changes a Recurrence by its id: its Todo fields and its Skip condition (`null` clears it). Every Occurrence that did
 * not change a field takes the new value, because Occurrences read their fields from the Recurrence. The first date, the
 * Status and the Schedules are not changed here. Records the change in Activity under the Recurrence id.
 */
async function saveRecurrence(
  ctx: MutationCtx,
  change: Omit<Change, "todo" | "kind" | "before" | "after">,
  index: number,
  id: Id<"recurrences">,
  fields: Record<string, unknown>,
  timezone: string,
  schedule?: { from?: string; rrule: string; counts_from?: Counting } & LeftOut,
) {
  const before = (await ctx.db.get(id))!;
  const refuse = (field: string, problem: string, code = "INVALID_TODO") => new ConvexError({ code, index, field, problem });
  if (fields.status !== undefined) throw refuse("status", "A Recurrence has no Status: change an Occurrence's Status by its Occurrence id.");
  if (fields.due === null) throw refuse("due", "A Recurrence needs its first date: `due` cannot be cleared.", "INVALID_DUE");
  const due = fields.due as Doc<"recurrences">["due"] | undefined;
  if (due !== undefined && due.date !== before.due.date) {
    throw refuse("due", `The first date of a Recurrence is ${before.due.date} and cannot change here; \`due\` changes its time only.`, "INVALID_DUE");
  }
  const changed = Object.entries(fields).filter(
    ([key, value]) => value !== undefined && !sameValue(key, value, before[key as keyof typeof before]),
  );
  let changedFrom: string | undefined;
  if (schedule !== undefined) {
    const { from, ...rest } = schedule;
    if (from !== undefined && (!isCalendarDate(from) || from <= before.due.date)) {
      throw refuse("schedule.from", `\`schedule.from\` is a date after the first date of the Recurrence (${before.due.date}), YYYY-MM-DD.`, "INVALID_SCHEDULE");
    }
    const start = from ?? before.schedules[before.schedules.length - 1].from;
    const checked = checkSchedule(rest, { ...(due ?? before.due), date: start });
    if ("problem" in checked) throw new ConvexError({ code: "INVALID_SCHEDULE", index, problem: checked.problem });
    // A Schedule covers the dates from its start until the next one: the new one replaces every Schedule that starts on or after it.
    const schedules = [...before.schedules.filter((existing) => existing.from < start), { from: start, ...checked.schedule }];
    if (!sameValue("schedules", schedules, before.schedules)) {
      changed.push(["schedules", schedules]);
      changedFrom = start;
    }
  }
  if (changed.length === 0) return shownIn(presentRecurrence(before), timezone);
  // Convex removes a field patched to undefined, so a cleared field (null) is written as undefined.
  await ctx.db.patch(id, Object.fromEntries(changed.map(([key, value]) => [key, value ?? undefined])));
  const afterDoc = (await ctx.db.get(id))!;
  const after = presentRecurrence(afterDoc);
  await recordChange(ctx, { ...change, todo: id, kind: "updated", before: presentRecurrence(before), after });
  if (changedFrom === undefined) return shownIn(after, timezone);
  const kept = await keepAsTodos(ctx, change, afterDoc, changedFrom, timezone);
  return { ...shownIn(after, timezone), ...(kept.length > 0 && { keptAsTodos: kept }) };
}

/**
 * After a Schedule change, the stored Occurrences from `from` on whose date the Schedule no longer gives become one-off
 * Todos on their dates: nothing the owner changed disappears silently. Each keeps its row and id (no longer an Occurrence id),
 * takes its fields from the Recurrence, and is recorded in Activity under its new id. Returns them for the answer.
 */
async function keepAsTodos(
  ctx: MutationCtx,
  change: Omit<Change, "todo" | "kind" | "before" | "after">,
  recurrence: Doc<"recurrences">,
  from: string,
  timezone: string,
) {
  const rows = await ctx.db.query("todos").withIndex("by_recurrence_date", (q) => q.eq("recurrence", recurrence._id)).collect();
  const kept = [];
  // Counted from Done, the settled Occurrences are the count: only the open ones the Schedule no longer gives are kept.
  const fromDone = countsFromDone(recurrence);
  for (const row of rows.filter((stored) => stored.originalDate! >= from && (!fromDone || stored.status === "open"))) {
    if (await givesDate(ctx, recurrence, row.originalDate!)) continue;
    const occurrence = overlay(recurrence, row.originalDate!, row);
    const { id, recurrenceId, originalDate, due, skipCondition, ...fields } = occurrence;
    void id;
    void recurrenceId;
    void skipCondition;
    // Convex removes a field patched to undefined.
    await ctx.db.patch(row._id, { ...fields, due, recurrence: undefined, originalDate: undefined, doneOn: undefined });
    const todo = present((await ctx.db.get(row._id))!);
    await recordChange(ctx, { ...change, todo: row._id, kind: "updated", before: occurrence, after: todo });
    kept.push({ ...shownIn(todo, timezone), originalDate });
  }
  return kept;
}

/**
 * Changes one Occurrence: its Status, notes and due (the time moved) are its own and stored on its first change; every
 * other field comes from its Recurrence, so a change to one of those is refused. Records the change in Activity under
 * the Occurrence id. A change that alters nothing stores nothing.
 */
async function saveOccurrence(
  ctx: MutationCtx,
  change: Omit<Change, "todo" | "kind" | "before" | "after">,
  index: number,
  id: string,
  { recurrence: raw, date }: { recurrence: string; date: string },
  fields: Record<string, unknown>,
  timezone: string,
) {
  const recurrenceId = ctx.db.normalizeId("recurrences", raw);
  const recurrence = recurrenceId === null ? null : await ctx.db.get(recurrenceId);
  const row = recurrence === null ? null : await findStored(ctx, recurrence._id, date);
  if (recurrence === null || (row === null && !(await givesDate(ctx, recurrence, date)))) {
    throw new ConvexError({ code: "UNKNOWN_TODO", index, id });
  }
  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (!["status", "notes", "due"].includes(field) || value === null) {
      throw new ConvexError({
        code: "INVALID_TODO",
        index,
        field,
        problem: `An Occurrence changes only its \`status\`, \`notes\` and \`due\`, and they cannot be cleared; \`${field}\` comes from its Recurrence.`,
      });
    }
  }
  const before = overlay(recurrence, date, row);
  const changed: OccurrenceChange = {};
  for (const key of ["status", "notes", "due"] as const) {
    const value = fields[key];
    if (value !== undefined && !sameValue(key, value, before[key])) Object.assign(changed, { [key]: value });
  }
  if (Object.keys(changed).length === 0) return shownIn(before, timezone);
  // A Schedule counted from Done counts the next Occurrence from the day of the Done, in the owner's zone.
  if (changed.status !== undefined && countsFromDone(recurrence)) {
    changed.doneOn = changed.status === "done" ? todayIn(timezone, Date.now()) : undefined;
  }
  const after = overlay(recurrence, date, await storeOccurrence(ctx, recurrence._id, date, changed));
  await recordChange(ctx, { ...change, todo: id, kind: "updated", before, after });
  return shownIn(after, timezone);
}

const isTodoId = (ctx: MutationCtx, id: string) => !parseOccurrenceId(id) && ctx.db.normalizeId("todos", id) !== null;

/**
 * Turns an existing Todo into a Recurrence: its fields (with any the entry carries) become the Recurrence's Todo shape,
 * its due the first date, and the same row becomes the Occurrence on that date, keeping its id, Status and Activity
 * history. The row then holds only its Status; every other field comes from the Recurrence. Activity records the change
 * under the Todo id, so its earlier history stays with it.
 */
async function turnIntoRecurrence(
  ctx: MutationCtx,
  change: Omit<Change, "todo" | "kind" | "before" | "after">,
  index: number,
  id: string,
  schedule: { rrule: string; counts_from?: Counting } & LeftOut,
  fields: Record<string, unknown>,
) {
  const todoId = ctx.db.normalizeId("todos", id)!;
  const found = await ctx.db.get(todoId);
  if (found === null || !isTodo(found)) throw new ConvexError({ code: "UNKNOWN_TODO", index, id });
  const merged: Record<string, unknown> = { ...present(found) };
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  const { id: ignored, status: newStatus, due: first, ...shape } = merged as ReturnType<typeof present> & Record<string, unknown>;
  void ignored;
  if (!first) throw new ConvexError({ code: "INVALID_TODO", index, field: "due" });
  const checked = checkSchedule(schedule, first);
  if ("problem" in checked) throw new ConvexError({ code: "INVALID_SCHEDULE", index, problem: checked.problem });
  const recurrenceId = await ctx.db.insert("recurrences", {
    ...(shape as { title: string }),
    due: first,
    schedules: [{ from: first.date, ...checked.schedule }],
  });
  // The row's own fields go: they now come from the Recurrence. Convex removes a field patched to undefined.
  await ctx.db.patch(todoId, {
    recurrence: recurrenceId,
    originalDate: first.date,
    status: newStatus,
    title: undefined,
    notes: undefined,
    source: undefined,
    labels: undefined,
    due: undefined,
  });
  const recurrence = (await ctx.db.get(recurrenceId))!;
  const after = overlay(recurrence, first.date, await ctx.db.get(todoId));
  await recordChange(ctx, { ...change, todo: todoId, kind: "updated", before: present(found), after });
  return presentRecurrence(recurrence);
}

/**
 * True when a saved value holds the same data as the stored one: object key order does not count,
 * Labels are a set, a cleared field (null) matches an absent one, and no Labels match an empty list.
 */
function sameValue(key: string, saved: unknown, stored: unknown): boolean {
  if (key === "labels") {
    const sorted = (labels: unknown) => JSON.stringify([...((labels as string[] | null | undefined) ?? [])].sort());
    return sorted(saved) === sorted(stored);
  }
  return JSON.stringify(canonical(saved ?? undefined)) === JSON.stringify(canonical(stored));
}

/** A value with its object keys sorted, so two orderings of the same data compare equal. */
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([field, inner]) => [field, canonical(inner)]))
      : value;

const labelKey = (name: string) => name.trim().toLowerCase();

/** The stored name of each Label, created on first use; matching ignores case and outer spaces. Repeats are dropped. */
async function resolveLabels(ctx: MutationCtx, names: string[]) {
  const resolved = new Map<string, string>();
  for (const name of names) {
    const key = labelKey(name);
    if (resolved.has(key)) continue;
    const existing = await ctx.db.query("labels").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (existing) resolved.set(key, existing.name);
    else {
      const created = name.trim();
      await ctx.db.insert("labels", { name: created, key });
      resolved.set(key, created);
    }
  }
  return [...resolved.values()];
}

/** Every Label with its count of open Todos. */
export const listLabels = ownerQuery({
  args: {},
  handler: async (ctx) => {
    // A Recurrence counts once, however many Occurrences it has: its stored Occurrences carry no Labels of their own.
    const open = [
      ...(await ctx.db.query("todos").collect()).filter((todo) => todo.status === "open"),
      ...(await ctx.db.query("recurrences").collect()),
    ];
    return (await ctx.db.query("labels").collect()).map(({ name, key }) => ({
      name,
      open: open.filter((item) => item.labels?.some((label) => labelKey(label) === key)).length,
    }));
  },
});

/**
 * Todos with the given Status that carry every Label in `labels`, match every word of `text` in the title or notes,
 * have an id in `ids`, and pass `due`. Every filter given must match. Times are shown in `timezone`.
 * The query never reads the clock: `now` is the instant of the call, passed in because Convex does not re-run a query as time passes.
 * Open Occurrences of Recurrences come in the same list: every one in a `due` range, or each Recurrence's next one with
 * no `due`. At most OCCURRENCES_PER_ANSWER Occurrences are returned; `occurrencesLeftOut` counts the rest.
 */
export const find = ownerQuery({
  args: {
    // "missed" is worked out, not stored: it finds the older missed Occurrences of Recurrences, never a Todo.
    status: v.union(status, v.literal("missed")),
    text: v.optional(v.string()),
    ids: v.optional(v.array(v.string())),
    labels: v.optional(v.array(v.string())),
    hasSkipCondition: v.optional(v.literal(true)),
    due: v.optional(v.union(v.literal("overdue"), v.object({ from: v.optional(v.string()), to: v.optional(v.string()) }))),
    now: v.number(),
    timezone: v.string(),
  },
  handler: async (ctx, { status, text, ids, labels, hasSkipCondition, due, now, timezone }) => {
    if (typeof due === "object" && [due.from, due.to].some((date) => date !== undefined && !isCalendarDate(date))) {
      throw new ConvexError({ code: "INVALID_DUE", problem: "`due` dates must be real dates, YYYY-MM-DD." });
    }
    if (!isValidTimeZone(timezone)) throw new ConvexError({ code: "INVALID_TIMEZONE" });
    const rows = await ctx.db.query("todos").collect();
    // A stored Occurrence is a row too, but it is read through its Recurrence, not as a Todo.
    let todos = rows.filter(isTodo).filter((todo) => todo.status === status);
    const stored = rows.filter((row) => row.recurrence !== undefined);
    const recurrences = await ctx.db.query("recurrences").collect();
    if (ids !== undefined) {
      const wanted = new Set(
        ids.flatMap((id) => {
          const normalised = ctx.db.normalizeId("todos", id);
          return normalised === null ? [] : [normalised];
        }),
      );
      todos = todos.filter((todo) => wanted.has(todo._id));
    }
    const words = (text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (item: { title: string; notes?: string; labels?: string[] }) =>
      (labels === undefined || labels.every((wanted) => item.labels?.some((label) => labelKey(label) === labelKey(wanted)))) &&
      words.every((word) => `${item.title} ${item.notes ?? ""}`.toLowerCase().includes(word));
    todos = todos.filter(matches);
    if (due !== undefined) todos = todos.filter((todo) => matchesDueFilter(todo, due, timezone, now));
    // A Recurrence has no Status: it passes as open. `due` is judged on its first date, as for a Todo. A Skip condition read ignores both.
    const named = (await findRecurrences(ctx, { ids, skipCondition: hasSkipCondition }))
      .filter(matches)
      .filter((recurrence) => hasSkipCondition || ((status === "open") && (due === undefined || matchesDueFilter({ status: "open", due: recurrence.due }, due, timezone, now))));
    const shownRecurrences = named.map((recurrence) => shownIn(presentRecurrence(recurrence), timezone));
    // A Skip condition filter asks for Recurrences, not for the Todos and Occurrences they make.
    if (hasSkipCondition) return { todos: shownRecurrences, occurrencesLeftOut: 0 };
    const wantedIds = ids === undefined ? undefined : new Set(ids);
    const { occurrences, leftOut } = readOccurrences(recurrences, {
      range: typeof due === "object" ? due : undefined,
      timezone,
      now,
      status,
      overdue: due === "overdue",
      stored,
      only: (occurrence) => matches(occurrence) && (wantedIds === undefined || wantedIds.has(occurrence.id)),
    });
    return {
      todos: [...todos.map((todo) => shownIn(present(todo), timezone)), ...occurrences, ...shownRecurrences],
      occurrencesLeftOut: leftOut,
    };
  },
});

/**
 * Deletes every Todo and Recurrence in one transaction. A Recurrence goes with its stored Occurrences, each recorded in
 * Activity under its Occurrence id. An unknown id or an Occurrence id throws, so nothing is deleted.
 */
export const remove = ownerMutation({
  args: { actor, reason: v.string(), ...origin, ids: v.array(v.string()) },
  handler: async (ctx, { ids, ...change }) => {
    const found: ({ todo: Doc<"todos"> } | { recurrence: Doc<"recurrences"> })[] = [];
    for (const raw of new Set(ids)) {
      const recurrenceId = parseOccurrenceId(raw) ? null : ctx.db.normalizeId("recurrences", raw);
      if (recurrenceId !== null) {
        const recurrence = await ctx.db.get(recurrenceId);
        if (recurrence !== null) {
          found.push({ recurrence });
          continue;
        }
      }
      const id = parseOccurrenceId(raw) ? null : ctx.db.normalizeId("todos", raw);
      const doc = id === null ? null : await ctx.db.get(id);
      if (parseOccurrenceId(raw) || (doc !== null && !isTodo(doc))) {
        throw new ConvexError({ code: "OCCURRENCE_NOT_DELETABLE", id: raw, problem: OCCURRENCE_NOT_DELETABLE });
      }
      if (doc === null) throw new ConvexError({ code: "UNKNOWN_TODO", id: raw });
      found.push({ todo: doc });
    }
    const deleted = [];
    for (const item of found) {
      if ("todo" in item) {
        await ctx.db.delete(item.todo._id);
        await recordChange(ctx, { ...change, todo: item.todo._id, kind: "deleted", before: present(item.todo) });
        deleted.push(present(item.todo));
        continue;
      }
      const { recurrence } = item;
      const rows = await ctx.db.query("todos").withIndex("by_recurrence_date", (q) => q.eq("recurrence", recurrence._id)).collect();
      for (const row of rows) {
        await ctx.db.delete(row._id);
        await recordChange(ctx, {
          ...change, todo: occurrenceId(recurrence._id, row.originalDate!), kind: "deleted", before: overlay(recurrence, row.originalDate!, row),
        });
      }
      await ctx.db.delete(recurrence._id);
      await recordChange(ctx, { ...change, todo: recurrence._id, kind: "deleted", before: presentRecurrence(recurrence) });
      deleted.push(presentRecurrence(recurrence));
    }
    return deleted;
  },
});

const OCCURRENCE_NOT_DELETABLE = "An Occurrence cannot be deleted. Save it with status dropped instead, to skip that date only.";

/** A row that is a Todo, not a stored Occurrence: it has a title. */
const isTodo = (row: Doc<"todos">): row is Doc<"todos"> & { title: string } => row.recurrence === undefined && row.title !== undefined;

/** A Todo as the tools return it: its id and its fields, without Convex's system fields. */
function present({ _id, _creationTime, recurrence, originalDate, title, ...fields }: Doc<"todos">) {
  void recurrence;
  void originalDate;
  void _creationTime;
  return { id: _id, title: title!, ...fields };
}
