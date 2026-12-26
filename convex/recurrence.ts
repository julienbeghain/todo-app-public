import { Temporal } from "temporal-polyfill";
import { RRuleTemporal } from "rrule-temporal";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { OCCURRENCES_PER_ANSWER, OPEN_RANGE_YEARS } from "./traceLimits";
import { checkLeftOut, leftOutTest, type LeftOut } from "./leftOut";
import { isDueIn, isOverdue, shownIn, type Due } from "./time";

/**
 * The Recurrence rules: every date a Schedule gives, the Occurrence id, and which Occurrences a read shows.
 * No tool holds date logic; `save` and `find` in todos.ts call this, and so will the web UI's queries.
 * Occurrences are worked out on read and never stored ahead (ADR-0005). Nothing here reads the clock.
 *
 * Dates are worked out as wall-clock dates in UTC, whatever the kind of the time. UTC has no clock
 * changes, so a Zoned 01:30 that a spring-forward night skips still gives its date, and `showDue`
 * (time.ts) places it in the owner's zone. The library would omit that date if the rule ran in the anchor zone.
 */

export type Recurrence = Doc<"recurrences">;

/** An Occurrence as `find` returns it: Todo fields, taken from its Recurrence, and the ids that name it. */
export type Occurrence = {
  id: string;
  recurrenceId: Id<"recurrences">;
  originalDate: string;
  /** "missed" is worked out, never stored: an open Occurrence older than the latest missed date (ADR-0005). */
  status: Doc<"todos">["status"] | "missed";
  title: string;
  notes?: string;
  source?: string;
  labels?: string[];
  skipCondition?: string;
  due: Due;
};

/** The id of the Occurrence of a Recurrence on its original date, `<recurrenceId>:<YYYY-MM-DD>`. */
export const occurrenceId = (recurrence: Id<"recurrences">, originalDate: string) => `${recurrence}:${originalDate}`;

/** The two parts of an Occurrence id, or undefined when `id` is not shaped like one. The Recurrence part is not checked. */
export function parseOccurrenceId(id: string): { recurrence: string; date: string } | undefined {
  const match = /^([^:]+):(\d{4}-\d{2}-\d{2})$/.exec(id);
  return match ? { recurrence: match[1], date: match[2] } : undefined;
}

/**
 * The Recurrences a read asks for by name: those whose id is in `ids`, and those with a Skip condition when
 * `skipCondition` is set; when both are given, a Recurrence must pass both. None when neither is given.
 */
export async function findRecurrences(ctx: QueryCtx, { ids, skipCondition }: { ids?: string[]; skipCondition?: true }): Promise<Recurrence[]> {
  if (ids === undefined && !skipCondition) return [];
  const all = ids === undefined
    ? await ctx.db.query("recurrences").collect()
    : (await Promise.all(ids.map((id) => ctx.db.normalizeId("recurrences", id)).map((id) => (id === null ? null : ctx.db.get(id))))).filter((found) => found !== null);
  return [...new Map(all.map((found) => [found._id, found])).values()].filter((found) => !skipCondition || found.skipCondition !== undefined);
}

/** The stored Occurrence of a Recurrence on an original date, if it was ever changed. */
export const findStored = (ctx: QueryCtx, recurrence: Id<"recurrences">, originalDate: string) =>
  ctx.db.query("todos").withIndex("by_recurrence_date", (q) => q.eq("recurrence", recurrence).eq("originalDate", originalDate)).unique();

/** The fields a change can set on one Occurrence: the rest come from its Recurrence. */
export type OccurrenceChange = { status?: Doc<"todos">["status"]; notes?: string; due?: Due; doneOn?: string };

/**
 * Stores an Occurrence on its first change and patches it on later ones. Convex has no unique index, so this
 * checks before it inserts; transactions are serializable, so a Recurrence and date never get a second row.
 */
export async function storeOccurrence(ctx: MutationCtx, recurrence: Id<"recurrences">, originalDate: string, change: OccurrenceChange) {
  const existing = await findStored(ctx, recurrence, originalDate);
  if (existing) {
    await ctx.db.patch(existing._id, change);
    return (await ctx.db.get(existing._id))!;
  }
  const id = await ctx.db.insert("todos", { recurrence, originalDate, status: "open", ...change });
  return (await ctx.db.get(id))!;
}

/** How a Schedule counts: from fixed dates, or from the date the last Occurrence was Done. */
export type Counting = "fixed_dates" | "last_done";

/** True when the Recurrence's Schedule counts from the last Done, so only one of its Occurrences is open. */
export const countsFromDone = (recurrence: Recurrence) => currentSchedule(recurrence).counts_from === "last_done";

/** True when the Schedule gives a date on `originalDate`; counted from Done, only its one open date. */
export async function givesDate(ctx: QueryCtx, recurrence: Recurrence, originalDate: string) {
  if (!countsFromDone(recurrence)) {
    return dateWindow(recurrence, shift(originalDate, { days: -1 }), shift(originalDate, { days: 1 })).includes(originalDate);
  }
  const rows = await ctx.db.query("todos").withIndex("by_recurrence_date", (q) => q.eq("recurrence", recurrence._id)).collect();
  return openDateFromDone(recurrence, rows) === originalDate;
}

/** How many dates the search for a next Occurrence tries, so a Schedule that leaves out everything ends. */
const MAX_DATES_TRIED = 2000;

const FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];

/** Checks a Schedule that starts on `first`. Returns what to store (RRULE and what it leaves out), or the problem in words. */
export function checkSchedule(
  { rrule, counts_from: countsFrom = "fixed_dates", ...left }: { rrule: string; counts_from?: Counting } & LeftOut,
  first: Due,
): { schedule: { rrule: string; counts_from: Counting } & LeftOut } | { problem: string } {
  const text = rrule.trim();
  if (text === "") return { problem: "`schedule.rrule` cannot be empty." };
  if (/[\n\r]|DTSTART|EXDATE/i.test(text)) {
    return { problem: "`schedule.rrule` is one RRULE line. The first date is the due date." };
  }
  const parts = new Map(text.replace(/^RRULE:/i, "").split(";").map((part) => part.split("=") as [string, string]).map(([key, value]) => [key.toUpperCase(), value]));
  const frequency = parts.get("FREQ")?.toUpperCase();
  if (frequency === undefined || !FREQUENCIES.includes(frequency)) {
    return { problem: "`schedule.rrule` needs FREQ of DAILY, WEEKLY, MONTHLY or YEARLY." };
  }
  if (!["fixed_dates", "last_done"].includes(countsFrom)) return { problem: "`schedule.counts_from` is fixed_dates or last_done." };
  if (parts.has("COUNT") && parts.has("UNTIL")) return { problem: "An RRULE cannot have both COUNT and UNTIL." };
  try {
    ruleFor(text, first).next(startOf(first), true);
  } catch (error) {
    return { problem: `The RRULE cannot be read: ${error instanceof Error ? error.message : String(error)}.` };
  }
  const checkedLeftOut = checkLeftOut(left, first.date);
  if ("problem" in checkedLeftOut) return checkedLeftOut;
  return { schedule: { rrule: text, counts_from: countsFrom, ...checkedLeftOut.leftOut } };
}

const startOf = (due: Due) => at(due.date, `${due.time ?? "00:00"}:00`);
const at = (date: string, time: string) => Temporal.ZonedDateTime.from(`${date}T${time}[UTC]`);

/** The rule for a Schedule starting on `first`; the first date always counts as an Occurrence (RFC 5545). */
const ruleFor = (rrule: string, first: Due, includeFirst = true) =>
  new RRuleTemporal({ rruleString: rrule, dtstart: startOf(first), includeDtstart: includeFirst, temporal: Temporal });

const shift = (date: string, duration: Temporal.DurationLike) => Temporal.PlainDate.from(date).add(duration).toString();

/** The Schedule in force now: the last one, which covers every date from its start on. */
const currentSchedule = ({ schedules }: Recurrence) => schedules[schedules.length - 1];

/** Whether a date is left out of the Recurrence's current Schedule: a set date, a calendar pattern or a public holiday. */
const leftOutOf = (recurrence: Recurrence) => {
  const schedule = currentSchedule(recurrence);
  return leftOutTest(schedule, schedule.from);
};

/**
 * One Schedule's stretch of a Recurrence: its dates run from `from` up to, not including, `until` (the start of the next
 * Schedule). The first Schedule counts its first date; a later one counts only the dates its rule gives from its `from`.
 */
type Segment = { from: string; until?: string; rule: RRuleTemporal; isLeftOut: (date: string) => boolean };

const segmentsOf = (recurrence: Recurrence): Segment[] =>
  recurrence.schedules.map((schedule, index) => ({
    from: schedule.from,
    until: recurrence.schedules[index + 1]?.from,
    rule: ruleFor(schedule.rrule, { ...recurrence.due, date: schedule.from }, index === 0),
    isLeftOut: leftOutTest(schedule, schedule.from),
  }));

const inSegment = (segment: Segment, date: string) => date >= segment.from && (segment.until === undefined || date < segment.until);

/** The original dates a Recurrence gives from `after` (a day before the range) to `before` (a day after it), ascending. */
function dateWindow(recurrence: Recurrence, after: string, before: string): string[] {
  const dates = segmentsOf(recurrence).flatMap((segment) => {
    if (before < segment.from || (segment.until !== undefined && after >= segment.until)) return [];
    const found = segment.rule.between(at(after < segment.from ? segment.from : after, "00:00:00"), at(before, "23:59:59"), true);
    return found.map((date) => date.toPlainDate().toString()).filter((date) => inSegment(segment, date) && !segment.isLeftOut(date));
  });
  return [...new Set(dates)].sort();
}

/**
 * The Occurrence of `recurrence` on `originalDate`, due as stored (not yet shown in a zone). Its stored row,
 * if it was changed, gives its Status, notes and due; every other field comes from the Recurrence.
 */
export function overlay(recurrence: Recurrence, originalDate: string, stored?: Doc<"todos"> | null): Occurrence & { status: Doc<"todos">["status"] } {
  const { _id, _creationTime, schedules, due, ...fields } = recurrence;
  void _creationTime;
  void schedules;
  return {
    ...fields,
    ...(stored?.notes !== undefined && { notes: stored.notes }),
    id: occurrenceId(_id, originalDate),
    recurrenceId: _id,
    originalDate,
    status: stored?.status ?? "open",
    due: stored?.due ?? { ...due, date: originalDate },
  };
}

/** The next Occurrence that is not overdue, or undefined when the Schedule has ended. */
function nextDate(recurrence: Recurrence, timezone: string, now: number, settled: Set<string>): string | undefined {
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timezone).toPlainDate().toString();
  let tried = 0;
  for (const segment of segmentsOf(recurrence)) {
    // Two days back is past in every zone, so no Occurrence that is still ahead is skipped.
    const start = shift(today, { days: -2 });
    let after = at(start < segment.from ? segment.from : start, "00:00:00");
    for (let next = segment.rule.next(after, true); next && tried < MAX_DATES_TRIED; next = segment.rule.next(after, false), tried++) {
      const date = next.toPlainDate().toString();
      if (segment.until !== undefined && date >= segment.until) break;
      if (!settled.has(date) && !segment.isLeftOut(date) && !isOverdue({ ...recurrence.due, date }, timezone, now)) return date;
      after = next;
    }
  }
  return undefined;
}

export const todayIn = (timezone: string, now: number) =>
  Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timezone).toPlainDate().toString();

/**
 * The one open Occurrence of a Schedule counted from the last Done, as its original date, or undefined when the series has ended.
 * Before any Occurrence is settled it is the first date. After that the RRULE's frequency and interval count from the last
 * settled Occurrence (by original date): the day it was Done, or for a Dropped one the date it was due. Its COUNT is the
 * number of Occurrences settled so far, not a rule counted from the new start, and its UNTIL and left-out dates still apply.
 * The date can lie in the past; a read shows it as due today (`dueFromDone`), and its id keeps this date.
 */
function openDateFromDone(recurrence: Recurrence, rows: Doc<"todos">[]): string | undefined {
  // Only what was settled since the current Schedule started counts, as a fixed-date Schedule counts from its own start.
  const start = currentSchedule(recurrence).from;
  const settled = rows
    .filter((row) => row.recurrence === recurrence._id && row.status !== "open" && row.originalDate !== undefined && row.originalDate >= start)
    .sort((a, b) => (a.originalDate! < b.originalDate! ? -1 : 1));
  const { rrule } = currentSchedule(recurrence);
  const count = /(?:^|;)COUNT=(\d+)/i.exec(rrule)?.[1];
  if (count !== undefined && settled.length >= Number(count)) return undefined;
  const isLeftOut = leftOutOf(recurrence);
  // An id is one Recurrence and date, so the open date can never be a date already settled in this Schedule.
  const taken = new Set(settled.map((row) => row.originalDate!));
  const last = settled.at(-1);
  if (last === undefined && !isLeftOut(start)) return start;
  const anchor = last === undefined ? start : last.status === "done" ? (last.doneOn ?? last.originalDate!) : last.originalDate!;
  const open = rrule.split(";").filter((part) => !/^COUNT=/i.test(part)).join(";");
  const rule = ruleFor(open, { ...recurrence.due, date: anchor });
  let after = startOf({ ...recurrence.due, date: anchor });
  for (let next = rule.next(after, false), tried = 0; next && tried < MAX_DATES_TRIED; next = rule.next(after, false), tried++) {
    const date = next.toPlainDate().toString();
    if (!taken.has(date) && !isLeftOut(date)) return date;
    after = next;
  }
  return undefined;
}

/**
 * The latest date of the Schedule whose due has passed, whatever its Status: it is the overdue date when it is open,
 * and every open date before it is Missed. Undefined when the Recurrence has not come due yet.
 */
function latestPastDate(recurrence: Recurrence, timezone: string, now: number): string | undefined {
  const segments = segmentsOf(recurrence);
  let tried = 0;
  for (const segment of segments.reverse()) {
    // Two days ahead is past in no zone yet, so the search starts at or after the latest past date.
    const ahead = shift(todayIn(timezone, now), { days: 2 });
    let before = at(segment.until !== undefined && segment.until < ahead ? segment.until : ahead, "00:00:00");
    for (let found = segment.rule.previous(before, false); found && tried < MAX_DATES_TRIED; found = segment.rule.previous(before, false), tried++) {
      const date = found.toPlainDate().toString();
      if (date < segment.from) break;
      if (!segment.isLeftOut(date) && isOverdue({ ...recurrence.due, date }, timezone, now)) return date;
      before = found;
    }
  }
  return undefined;
}

/** The open Occurrence of a Schedule counted from Done, due today when its date has passed, unless its own time was moved. */
function dueFromDone<T extends Occurrence>(occurrence: T, stored: Doc<"todos"> | undefined, timezone: string, now: number): T {
  const today = todayIn(timezone, now);
  if (stored?.due !== undefined || occurrence.originalDate >= today) return occurrence;
  return { ...occurrence, due: { ...occurrence.due, date: today } };
}

/**
 * The Occurrences with Status `status` a read shows, ascending by when they are due, at most OCCURRENCES_PER_ANSWER of them.
 * `stored` holds the stored Occurrences (Todo rows linked to a Recurrence): they replace the worked-out ones on their
 * original dates, so a Done or Dropped date is not open and a changed one shows its own changes.
 * Open ones: with a `range` (dates in `timezone`, either end optional) every Occurrence in it, an open end reading
 * OPEN_RANGE_YEARS from `from`; with no range, each Recurrence's next Occurrence that is not settled.
 * Only the latest date whose due has passed is overdue; the open ones before it are Missed, which a read with
 * `status: "missed"` returns, in its `range` (an open end reads from the first date or to today). An open read
 * with a range still lists them as open, and one with no range shows each Recurrence's overdue Occurrence and its next one.
 * `overdue` keeps only the overdue Occurrence of each Recurrence.
 * Done and Dropped ones exist only once stored: every stored one, or those in the range. They are never overdue or Missed.
 * `only` drops Occurrences before the cap is applied.
 */
export function readOccurrences(
  recurrences: Recurrence[],
  read: {
    range?: { from?: string; to?: string };
    timezone: string;
    now: number;
    status?: Doc<"todos">["status"] | "missed";
    overdue?: boolean;
    stored?: Doc<"todos">[];
    only?: (occurrence: Occurrence) => boolean;
  },
) {
  const { range, timezone, now, status = "open", overdue = false, stored = [], only = () => true } = read;
  const inRange = (occurrence: Occurrence) => range === undefined || isDueIn(occurrence.due, range, timezone);
  const all = recurrences.flatMap((recurrence) => {
    const rows = new Map(stored.filter((row) => row.recurrence === recurrence._id).map((row) => [row.originalDate!, row]));
    const isOpen = status === "open" || status === "missed";
    // Counted from Done, one Occurrence is open and it is never on a past date, so nothing is overdue by date or Missed.
    const fromDone = countsFromDone(recurrence);
    const latest = isOpen && !fromDone ? latestPastDate(recurrence, timezone, now) : undefined;
    const isMissed = (occurrence: Occurrence) =>
      occurrence.status === "open" && latest !== undefined && occurrence.originalDate < latest && isOverdue(occurrence.due, timezone, now);
    const worked = () =>
      dateWindow(
        recurrence,
        range?.from === undefined ? recurrence.due.date : shift(range.from, { days: -1 }),
        range?.to === undefined
          ? shift(status === "missed" ? todayIn(timezone, now) : (range?.from ?? recurrence.due.date), status === "missed" ? {} : { years: OPEN_RANGE_YEARS })
          : shift(range.to, { days: 1 }),
      );
    // A stored Occurrence whose time was moved to another date is still found by its original date.
    const storedOpen = [...rows].filter(([, row]) => row.status === "open").map(([date]) => date);
    const openFromDone = () => [openDateFromDone(recurrence, [...rows.values()])].filter((date) => date !== undefined);
    let candidates: string[];
    if (fromDone && status === "missed") candidates = [];
    else if (fromDone && status === "open") candidates = openFromDone();
    else if (overdue) candidates = status === "open" ? [latest].filter((date) => date !== undefined) : [];
    else if (status === "missed") candidates = [...new Set([...worked(), ...storedOpen])];
    else if (status !== "open") candidates = [...rows.keys()];
    else if (range) candidates = [...new Set([...worked(), ...storedOpen])];
    else {
      const settled = new Set([...rows].filter(([, row]) => row.status !== "open").map(([date]) => date));
      candidates = [...new Set([latest, nextDate(recurrence, timezone, now, settled)].filter((date) => date !== undefined))];
    }
    return candidates
      .map((date) => overlay(recurrence, date, rows.get(date)))
      .map((occurrence) => (fromDone && occurrence.status === "open" ? dueFromDone(occurrence, rows.get(occurrence.originalDate), timezone, now) : occurrence))
      .map((occurrence) => (status === "missed" && isMissed(occurrence) ? { ...occurrence, status: "missed" as const } : occurrence))
      .filter(
        (occurrence) =>
          occurrence.status === status &&
          (!overdue || isOverdue(occurrence.due, timezone, now)) &&
          inRange(occurrence) &&
          only(occurrence),
      );
  });
  const shown = all.map((occurrence) => shownIn(occurrence, timezone));
  const key = ({ due }: { due?: { date: string; time?: string } }) => `${due?.date}T${due?.time ?? "00:00"}`;
  shown.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return { occurrences: shown.slice(0, OCCURRENCES_PER_ANSWER), leftOut: Math.max(0, shown.length - OCCURRENCES_PER_ANSWER) };
}

/** A Recurrence as `save` returns it: its id and fields, with its Schedules. */
export function presentRecurrence({ _id, _creationTime, ...fields }: Recurrence) {
  void _creationTime;
  return { id: _id, ...fields };
}
