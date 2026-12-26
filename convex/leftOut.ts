import Holidays from "date-holidays";
import { Temporal } from "temporal-polyfill";
import { RRuleTemporal } from "rrule-temporal";

/**
 * What a Schedule leaves out: set dates, calendar patterns and the public holidays of a region (ADR-0006).
 * A left-out date is removed after the RRULE's COUNT is applied, so it does not extend the series (RFC 5545 EXDATE).
 * Dates are compared as original dates, YYYY-MM-DD, the same dates a Recurrence's Occurrences carry.
 */
export type LeftOut = { except_dates?: string[]; except_patterns?: string[]; holiday_region?: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const REGION = /^([A-Z]{2})(?:-([A-Z0-9]{1,3}))?$/;

/** The holiday data of an ISO 3166-2 region such as `GB-ENG` or `BE`, or undefined when the dataset does not know it. */
function holidaysOf(region: string) {
  const [, country, state] = REGION.exec(region) ?? [];
  if (country === undefined) return undefined;
  const known = new Holidays();
  if (!(country in (known.getCountries() ?? {}))) return undefined;
  const states = known.getStates(country) as Record<string, string> | undefined;
  if (state !== undefined && !(states && state in states)) return undefined;
  return state === undefined ? new Holidays(country) : new Holidays(country, state);
}

const midnight = (date: string, time = "00:00:00") => Temporal.ZonedDateTime.from(`${date}T${time}[UTC]`);

/** A calendar pattern as a rule that starts on the Recurrence's first date; it counts dates only. */
const patternRule = (pattern: string, first: string) =>
  new RRuleTemporal({ rruleString: pattern, dtstart: midnight(first), temporal: Temporal });

/** Checks what a Schedule leaves out. Returns it as stored, or the problem in words. */
export function checkLeftOut(input: LeftOut, first: string): { leftOut: LeftOut } | { problem: string } {
  const leftOut: LeftOut = {};
  if (input.except_dates !== undefined) {
    const bad = input.except_dates.find((date) => !DATE.test(date) || Number.isNaN(Date.parse(date)));
    if (bad !== undefined) return { problem: `\`except_dates\` holds dates as YYYY-MM-DD; "${bad}" is not one.` };
    leftOut.except_dates = [...new Set(input.except_dates)].sort();
  }
  if (input.except_patterns !== undefined) {
    const patterns: string[] = [];
    for (const raw of input.except_patterns) {
      const text = raw.trim().replace(/^RRULE:/i, "");
      if (text === "" || /[\n\r]|DTSTART|EXDATE|COUNT|UNTIL/i.test(text)) {
        return { problem: `\`except_patterns\` holds one RRULE line each, with no COUNT or UNTIL; "${raw}" is not one.` };
      }
      try {
        patternRule(text, first).next(midnight(first), true);
      } catch (error) {
        return { problem: `The pattern "${raw}" cannot be read: ${error instanceof Error ? error.message : String(error)}.` };
      }
      patterns.push(text);
    }
    leftOut.except_patterns = patterns;
  }
  if (input.holiday_region !== undefined) {
    const region = input.holiday_region.trim().toUpperCase();
    if (holidaysOf(region) === undefined) {
      return { problem: `\`holiday_region\` "${input.holiday_region}" is not a known region. Use an ISO 3166-2 code such as GB-ENG, GB-SCT, GB-WLS, GB-NIR or BE.` };
    }
    leftOut.holiday_region = region;
  }
  return { leftOut };
}

/** A test of whether an original date is left out of a Schedule that starts on `first`. */
export function leftOutTest(leftOut: LeftOut, first: string): (date: string) => boolean {
  const dates = new Set(leftOut.except_dates);
  const patterns = (leftOut.except_patterns ?? []).map((pattern) => patternRule(pattern, first));
  const region = leftOut.holiday_region === undefined ? undefined : holidaysOf(leftOut.holiday_region);
  const holidays = new Map<number, Set<string>>();
  const holidaysIn = (year: number) => {
    if (!holidays.has(year)) {
      const found = (region?.getHolidays(year, "en") ?? [])
        .filter(({ type }) => type === "public" || type === "bank")
        .map(({ date }) => date.slice(0, 10));
      holidays.set(year, new Set(found));
    }
    return holidays.get(year)!;
  };
  return (date) =>
    dates.has(date) ||
    holidaysIn(Number(date.slice(0, 4))).has(date) ||
    patterns.some((rule) => rule.between(midnight(date), midnight(date, "23:59:59"), true).length > 0);
}
