import { Temporal } from "temporal-polyfill";
import type { Infer } from "convex/values";
import type { due as dueValidator } from "./schema";

/** True when `timeZone` is an IANA zone name this runtime knows. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** An instant as local date, time and UTC offset in `timeZone`, e.g. `2026-07-01T11:00:00+01:00`. */
export function formatInstant(epochMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "longOffset",
  }).formatToParts(new Date(epochMs));
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  const offset = get("timeZoneName").replace("GMT", "") || "+00:00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}${offset}`;
}

/** Parses an ISO 8601 instant that carries `Z` or a UTC offset. Returns undefined for anything else. */
export function parseInstant(text: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(text)) return undefined;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? undefined : ms;
}

/** A due date as stored, exactly as entered: a date, and optionally a time with its kind. A Zoned time carries its anchor zone. */
export type Due = Infer<typeof dueValidator>;

/** A due date as the Agent enters it: the shape of `Due`, but `kind` is any text until `checkDue` has checked it. */
export type DueInput = { date: string; time?: string; kind?: string; zone?: string };

/**
 * Checks a due date the Agent entered. A Zoned time with no zone is anchored in `timezone`.
 * Returns the due as it is stored, or the problem in words.
 */
export function checkDue(input: DueInput, timezone: string): { due: Due } | { problem: string } {
  const { date, time, kind, zone } = input;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isDate(date)) return { problem: "`date` must be a real date, YYYY-MM-DD." };
  if (time === undefined) {
    return kind === undefined && zone === undefined
      ? { due: { date } }
      : { problem: "`kind` and `zone` belong to a time. Leave them out of a date with no time." };
  }
  if (!/^\d{2}:\d{2}$/.test(time) || !isTime(time)) return { problem: "`time` must be a real time, HH:MM." };
  if (kind === "floating") {
    return zone === undefined ? { due: { date, time, kind } } : { problem: "A Floating time has no zone." };
  }
  if (kind !== "zoned") return { problem: "A time needs `kind`: zoned or floating." };
  if (zone !== undefined && !isValidTimeZone(zone)) return { problem: "`zone` must be an IANA zone name such as Europe/London." };
  return { due: { date, time, kind, zone: zone ?? timezone } };
}

const isDate = (date: string) => attempt(() => Temporal.PlainDate.from(date, { overflow: "reject" }));
const isTime = (time: string) => attempt(() => Temporal.PlainTime.from(time, { overflow: "reject" }));
function attempt(run: () => unknown): boolean {
  try {
    run();
    return true;
  } catch {
    return false;
  }
}

/** The due as the owner reads it in `timezone`. A Zoned time is converted and states its anchor zone; a Floating time keeps its hour. */
export function showDue(due: Due, timezone: string) {
  if (due.time === undefined) return { date: due.date };
  if (due.kind === "floating") return { date: due.date, time: due.time, kind: due.kind };
  const shown = anchored(due).withTimeZone(timezone);
  return {
    date: shown.toPlainDate().toString(),
    time: shown.toPlainTime().toString({ smallestUnit: "minute" }),
    kind: due.kind,
    zone: timezone,
    anchor_zone: due.zone,
  };
}

/** True when the due falls on a date from `from` to `to` (both inclusive, both optional) in `timezone`. */
export function isDueIn(due: Due, range: { from?: string; to?: string }, timezone: string): boolean {
  const { date } = showDue(due, timezone);
  return (range.from === undefined || date >= range.from) && (range.to === undefined || date <= range.to);
}

/** True when the due moment is at or before `nowMs`. A date with no time is due at the end of that day, and a Floating time is judged in `timezone`. */
export function isOverdue(due: Due, timezone: string, nowMs: number): boolean {
  if (due.time === undefined) {
    return Temporal.PlainDate.from(due.date).add({ days: 1 }).toZonedDateTime(timezone).epochMilliseconds <= nowMs;
  }
  const zoned = due.kind === "zoned" ? anchored(due) : plain(due).toZonedDateTime(timezone);
  return zoned.epochMilliseconds <= nowMs;
}

const plain = (due: Due) => Temporal.PlainDateTime.from(`${due.date}T${due.time}`);
const anchored = (due: Due) => plain(due).toZonedDateTime(due.zone!);

/** True when `date` is a real date written YYYY-MM-DD. */
export const isCalendarDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && isDate(date);

/** A Todo, or a Todo's value in Activity, with its due time shown in `timezone`. */
export const shownIn = <T extends { due?: Due }>(todo: T, timezone: string) =>
  (todo?.due ? { ...todo, due: showDue(todo.due, timezone) } : todo) as Omit<T, "due"> & { due?: ReturnType<typeof showDue> };

/** What a `find` due filter asks for: the open Todos that are overdue, or a date range in the owner's zone. */
export type DueFilter = "overdue" | { from?: string; to?: string };

/** True when a Todo with this Status and due passes the filter, judged at `nowMs` in `timezone`. A Todo with no due never passes. */
export function matchesDueFilter(todo: { status: string; due?: Due }, filter: DueFilter, timezone: string, nowMs: number): boolean {
  if (todo.due === undefined) return false;
  return filter === "overdue"
    ? todo.status === "open" && isOverdue(todo.due, timezone, nowMs)
    : isDueIn(todo.due, filter, timezone);
}
