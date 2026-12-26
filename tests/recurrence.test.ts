/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, test, vi } from "vitest";
import { connectAgent } from "./agent";

afterEach(() => vi.useRealTimers());

type Agent = Awaited<ReturnType<typeof connectAgent>>;

/** The clock stands on Sunday 2026-11-29, 12:00 in London. */
async function agentOnSunday() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
  return connectAgent();
}

async function saveRecurrence(
  agent: Agent,
  rrule: string,
  due: Record<string, string> = { date: "2026-12-05" },
  extra: Record<string, unknown> = {},
) {
  const saved = await agent.call("save_todos", {
    timezone: "Europe/London",
    reason: "Seed",
    todos: [{ title: "Take vitamins", schedule: { rrule }, due, ...extra }],
  });
  return saved;
}

const dates = (result: { data: any }) => (result.data.todos as any[]).map((t) => t.due.date);

const findRange = (agent: Agent, from: string, to: string, timezone = "Europe/London") =>
  agent.call("find_todos", { timezone, due: { from, to } });

describe("saving a Recurrence", () => {
  test("a Schedule makes a Recurrence with the whole Todo shape, due on its first date", async () => {
    const agent = await agentOnSunday();
    const saved = await saveRecurrence(
      agent,
      "FREQ=WEEKLY;BYDAY=SA",
      { date: "2026-12-05", time: "09:00", kind: "floating" },
      { notes: "With food", source: "chat", labels: ["Health"] },
    );

    expect(saved.isError).toBe(false);
    expect(saved.data.todos[0]).toMatchObject({
      title: "Take vitamins",
      notes: "With food",
      source: "chat",
      labels: ["Health"],
      due: { date: "2026-12-05", time: "09:00", kind: "floating" },
      schedules: [{ from: "2026-12-05", rrule: "FREQ=WEEKLY;BYDAY=SA" }],
    });
  });

  test("an RRULE the library cannot parse refuses the whole batch", async () => {
    const agent = await agentOnSunday();
    const refused = await agent.call("save_todos", {
      reason: "Seed",
      todos: [{ title: "Fine" }, { title: "Bad", due: { date: "2026-12-05" }, schedule: { rrule: "FREQ=SOMETIMES" } }],
    });

    expect(refused.isError).toBe(true);
    expect(refused.data.error).toMatchObject({ code: "INVALID_SCHEDULE", index: 1 });
    expect((await agent.call("find_todos", {})).data.todos).toEqual([]);
  });

  test.each([
    ["COUNT and UNTIL together", "FREQ=DAILY;COUNT=3;UNTIL=20261231"],
    ["a frequency finer than a day", "FREQ=HOURLY"],
    ["no frequency", "BYDAY=SA"],
    ["an empty RRULE", " "],
  ])("%s is refused", async (_, rrule) => {
    const agent = await agentOnSunday();
    const refused = await saveRecurrence(agent, rrule);
    expect(refused.data.error.code).toBe("INVALID_SCHEDULE");
  });

  test("a Schedule needs a due date and a title", async () => {
    const agent = await agentOnSunday();
    const noDue = await agent.call("save_todos", { reason: "Seed", todos: [{ title: "x", schedule: { rrule: "FREQ=DAILY" } }] });
    expect(noDue.data.error).toMatchObject({ code: "INVALID_TODO", field: "due" });
  });
});

describe("finding Occurrences in a range", () => {
  test("a weekly Recurrence shows each Saturday beside Todos, with an Occurrence id", async () => {
    const agent = await agentOnSunday();
    const saved = await saveRecurrence(agent, "FREQ=WEEKLY;BYDAY=SA");
    const recurrenceId = saved.data.todos[0].id;
    await agent.call("save_todos", { reason: "Seed", todos: [{ title: "Plain Todo", due: { date: "2026-12-07" } }] });

    const found = await findRange(agent, "2026-12-01", "2026-12-20");

    expect(found.data.todos.map((t: any) => [t.title, t.due.date])).toEqual([
      ["Plain Todo", "2026-12-07"],
      ["Take vitamins", "2026-12-05"],
      ["Take vitamins", "2026-12-12"],
      ["Take vitamins", "2026-12-19"],
    ]);
    expect(found.data.todos[1]).toMatchObject({
      id: `${recurrenceId}:2026-12-05`,
      recurrence_id: recurrenceId,
      original_date: "2026-12-05",
      status: "open",
    });
    expect(found.data.occurrences_left_out).toBe(0);
  });

  test("a range 10 years ahead gives its Saturdays", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=WEEKLY;BYDAY=SA");
    expect(dates(await findRange(agent, "2036-11-01", "2036-11-30"))).toEqual([
      "2036-11-01", "2036-11-08", "2036-11-15", "2036-11-22", "2036-11-29",
    ]);
  });

  test("every 3 days counts from the first date", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=DAILY;INTERVAL=3", { date: "2026-12-01" });
    expect(dates(await findRange(agent, "2026-12-01", "2026-12-12"))).toEqual([
      "2026-12-01", "2026-12-04", "2026-12-07", "2026-12-10",
    ]);
  });

  test("the last weekday of the month", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1", { date: "2026-12-31" });
    expect(dates(await findRange(agent, "2026-12-01", "2027-05-31"))).toEqual([
      "2026-12-31", "2027-01-29", "2027-02-26", "2027-03-31", "2027-04-30", "2027-05-31",
    ]);
  });

  test("a count end stops the series, and so does an end date", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=DAILY;COUNT=10", { date: "2026-12-01" });
    expect(dates(await findRange(agent, "2026-12-01", "2027-12-31"))).toHaveLength(10);

    const other = await agentOnSunday();
    await saveRecurrence(other, "FREQ=WEEKLY;BYDAY=SA;UNTIL=20261219", { date: "2026-12-05" });
    expect(dates(await findRange(other, "2026-12-01", "2027-12-31"))).toEqual(["2026-12-05", "2026-12-12", "2026-12-19"]);
  });

  test("a range with one bound reads up to 10 years from it", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=MONTHLY;COUNT=3", { date: "2026-12-01" });
    expect(dates(await agent.call("find_todos", { timezone: "Europe/London", due: { to: "2027-01-15" } }))).toEqual([
      "2026-12-01", "2027-01-01",
    ]);
    expect(dates(await agent.call("find_todos", { timezone: "Europe/London", due: { from: "2027-01-01" } }))).toEqual([
      "2027-01-01", "2027-02-01",
    ]);
  });

  test("an answer holds at most 200 Occurrences and says how many were left out", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=DAILY", { date: "2026-12-01" });

    const found = await findRange(agent, "2026-12-01", "2027-12-31"); // 396 days

    expect(found.data.todos).toHaveLength(200);
    expect(found.data.occurrences_left_out).toBe(196);
    expect(found.data.todos[0].due.date).toBe("2026-12-01");
  });

  test("only open Occurrences exist: a done or dropped search finds none", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=WEEKLY;BYDAY=SA");
    const done = await agent.call("find_todos", { timezone: "UTC", status: "done", due: { from: "2026-12-01", to: "2026-12-31" } });
    expect(done.data.todos).toEqual([]);
  });

  test("the text and Label filters apply to Occurrences", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=WEEKLY;BYDAY=SA", { date: "2026-12-05" }, { labels: ["Health"] });
    const range = { due: { from: "2026-12-01", to: "2026-12-10" } };
    expect(dates(await agent.call("find_todos", { text: "vitamins", labels: ["health"], ...range }))).toEqual(["2026-12-05"]);
    expect((await agent.call("find_todos", { text: "bills", ...range })).data.todos).toEqual([]);
    expect((await agent.call("find_todos", { labels: ["Work"], ...range })).data.todos).toEqual([]);
  });

  test("an Occurrence id in `ids` finds that Occurrence", async () => {
    const agent = await agentOnSunday();
    const id = (await saveRecurrence(agent, "FREQ=WEEKLY;BYDAY=SA")).data.todos[0].id;
    const found = await agent.call("find_todos", { ids: [`${id}:2026-12-12`], due: { from: "2026-12-01", to: "2026-12-31" } });
    expect(dates(found)).toEqual(["2026-12-12"]);
  });
});

describe("finding with no range", () => {
  test("shows each Recurrence's overdue Occurrence and its next one, and moves on as days pass", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=WEEKLY;BYDAY=SA", { date: "2026-12-05", time: "09:00", kind: "floating" });

    expect(dates(await agent.call("find_todos", { timezone: "Europe/London" }))).toEqual(["2026-12-05"]);

    vi.setSystemTime(new Date("2026-12-05T08:00:00Z")); // 09:00 is still ahead
    expect(dates(await agent.call("find_todos", { timezone: "Europe/London" }))).toEqual(["2026-12-05"]);

    vi.setSystemTime(new Date("2026-12-05T12:00:00Z")); // 09:00 has passed: that date is overdue
    expect(dates(await agent.call("find_todos", { timezone: "Europe/London" }))).toEqual(["2026-12-05", "2026-12-12"]);
  });

  test("a Recurrence that has not started shows its first date, and one that ended shows only its overdue last date", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=WEEKLY;BYDAY=SA", { date: "2027-06-05" });
    await saveRecurrence(agent, "FREQ=DAILY;COUNT=2", { date: "2026-11-01" });
    expect(dates(await agent.call("find_todos", { timezone: "Europe/London" }))).toEqual(["2026-11-02", "2027-06-05"]);
  });
});

describe("times", () => {
  test("a Floating time keeps its hour in every zone, across a clock change", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=WEEKLY;BYDAY=SA", { date: "2026-03-21", time: "09:00", kind: "floating" });

    for (const zone of ["Europe/London", "Asia/Tokyo"]) {
      const found = await findRange(agent, "2026-03-21", "2026-04-04", zone);
      expect(found.data.todos.map((t: any) => t.due.time)).toEqual(["09:00", "09:00", "09:00"]);
    }
  });

  test("a Zoned time keeps its hour in its anchor zone, so its instant moves with the clock change", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=WEEKLY;BYDAY=SA", { date: "2026-03-21", time: "09:00", kind: "zoned", zone: "Europe/London" });

    const london = await findRange(agent, "2026-03-21", "2026-04-04", "Europe/London");
    expect(london.data.todos.map((t: any) => t.due.time)).toEqual(["09:00", "09:00", "09:00"]);
    const tokyo = await findRange(agent, "2026-03-21", "2026-04-04", "Asia/Tokyo");
    expect(tokyo.data.todos.map((t: any) => t.due.time)).toEqual(["18:00", "18:00", "17:00"]);
  });

  test("a Zoned time inside a clock-change gap is not lost", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=WEEKLY;BYDAY=SU", { date: "2026-03-22", time: "01:30", kind: "zoned", zone: "Europe/London" });

    const found = await findRange(agent, "2026-03-22", "2026-04-05");

    expect(found.data.todos.map((t: any) => [t.due.date, t.due.time])).toEqual([
      ["2026-03-22", "01:30"],
      ["2026-03-29", "02:30"], // 01:30 does not exist that night: it shows an hour later
      ["2026-04-05", "01:30"],
    ]);
    expect(found.data.todos[1].original_date).toBe("2026-03-29");
  });

  test("a range is judged on the date as the owner reads it", async () => {
    const agent = await agentOnSunday();
    await saveRecurrence(agent, "FREQ=WEEKLY;BYDAY=SA", { date: "2026-12-05", time: "23:30", kind: "zoned", zone: "Europe/London" });

    expect(dates(await findRange(agent, "2026-12-06", "2026-12-06", "Asia/Tokyo"))).toEqual(["2026-12-06"]);
    expect(await findRange(agent, "2026-12-05", "2026-12-05", "Asia/Tokyo")).toMatchObject({ data: { todos: [] } });
  });
});

describe("server instructions", () => {
  test("define Recurrence, Schedule and Occurrence as facts, with no procedures", async () => {
    const agent = await agentOnSunday();
    const instructions = agent.client.getInstructions() ?? "";

    expect(instructions).toMatch(/A Recurrence is/);
    expect(instructions).toMatch(/A Schedule is/);
    expect(instructions).toMatch(/An Occurrence is/);
    expect(instructions).toMatch(/Fixed dates:/);
    expect(instructions).toMatch(/From the last Done:/);
    expect(instructions).not.toMatch(/\b(first|then|step|always call|you should|must call)\b/i);
  });
});

const WEEKDAYS = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";

async function saveWith(agent: Agent, schedule: Record<string, unknown>, due = { date: "2026-12-21" }) {
  return agent.call("save_todos", {
    timezone: "Europe/London",
    reason: "Seed",
    todos: [{ title: "Water the plants", schedule, due }],
  });
}

describe("leaving dates out of a Schedule", () => {
  test("set dates are left out, and the Schedule keeps them", async () => {
    const agent = await agentOnSunday();
    const saved = await saveWith(agent, { rrule: "FREQ=DAILY", except_dates: ["2026-12-23", "2026-12-24"] });

    expect(saved.isError).toBe(false);
    expect(saved.data.todos[0].schedules[0]).toMatchObject({ except_dates: ["2026-12-23", "2026-12-24"] });
    expect(dates(await findRange(agent, "2026-12-21", "2026-12-26"))).toEqual(["2026-12-21", "2026-12-22", "2026-12-25", "2026-12-26"]);
  });

  test("a left-out date does not extend a COUNT, and the next date skips it", async () => {
    const agent = await agentOnSunday();
    await saveWith(agent, { rrule: "FREQ=DAILY;COUNT=3", except_dates: ["2026-12-22"] });
    expect(dates(await findRange(agent, "2026-12-01", "2026-12-31"))).toEqual(["2026-12-21", "2026-12-23"]);
  });

  test("with no range, the next Occurrence is the first date that is not left out", async () => {
    const agent = await agentOnSunday();
    await saveWith(agent, { rrule: "FREQ=DAILY", except_dates: ["2026-11-29", "2026-11-30"] }, { date: "2026-11-29" });
    expect(dates(await agent.call("find_todos", { timezone: "Europe/London" }))).toEqual(["2026-12-01"]);
  });

  test("a calendar pattern is left out: weekdays except Fridays", async () => {
    const agent = await agentOnSunday();
    await saveWith(agent, { rrule: WEEKDAYS, except_patterns: ["FREQ=WEEKLY;BYDAY=FR"] });
    expect(dates(await findRange(agent, "2026-12-21", "2026-12-28"))).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-28"]);
  });

  test("a monthly pattern is left out in every month", async () => {
    const agent = await agentOnSunday();
    await saveWith(agent, { rrule: "FREQ=DAILY", except_patterns: ["FREQ=MONTHLY;BYMONTHDAY=1"] }, { date: "2026-12-30" });
    expect(dates(await findRange(agent, "2026-12-30", "2027-02-02"))).toEqual([
      "2026-12-30", "2026-12-31", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08",
      "2027-01-09", "2027-01-10", "2027-01-11", "2027-01-12", "2027-01-13", "2027-01-14", "2027-01-15", "2027-01-16", "2027-01-17",
      "2027-01-18", "2027-01-19", "2027-01-20", "2027-01-21", "2027-01-22", "2027-01-23", "2027-01-24", "2027-01-25", "2027-01-26",
      "2027-01-27", "2027-01-28", "2027-01-29", "2027-01-30", "2027-01-31", "2027-02-02",
    ]);
  });

  test("GB-ENG bank holidays are left out of weekdays", async () => {
    const agent = await agentOnSunday();
    const saved = await saveWith(agent, { rrule: WEEKDAYS, holiday_region: "GB-ENG" });

    expect(saved.data.todos[0].schedules[0].holiday_region).toBe("GB-ENG");
    // 25 Dec 2026 (Christmas Day) and 28 Dec (its substitute for Boxing Day) are bank holidays; 1 Jan 2027 too.
    expect(dates(await findRange(agent, "2026-12-21", "2027-01-04"))).toEqual([
      "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-04",
    ]);
  });

  test("a region without a state works, and holidays years ahead are found", async () => {
    const agent = await agentOnSunday();
    await saveWith(agent, { rrule: WEEKDAYS, holiday_region: "BE" }, { date: "2026-12-21" });
    // Christmas Day 2036 is a Thursday; Belgium has no Boxing Day, so only 25 Dec goes.
    expect(dates(await findRange(agent, "2036-12-24", "2036-12-26"))).toEqual(["2036-12-24", "2036-12-26"]);
    // Different regions differ: 26 Dec is a bank holiday in England but not in Belgium.
    await saveWith(agent, { rrule: WEEKDAYS, holiday_region: "GB-ENG" }, { date: "2026-12-21" });
    expect(dates(await findRange(agent, "2036-12-26", "2036-12-26"))).toEqual(["2036-12-26"]);
  });

  test("an unknown region refuses the whole batch", async () => {
    const agent = await agentOnSunday();
    const refused = await saveWith(agent, { rrule: WEEKDAYS, holiday_region: "GB-XYZ" });
    expect(refused.isError).toBe(true);
    expect(refused.data.error).toMatchObject({ code: "INVALID_SCHEDULE" });
    expect(refused.data.error.message).toMatch(/GB-XYZ/);
    expect((await agent.call("find_todos", {})).data.todos).toEqual([]);
    expect((await saveWith(agent, { rrule: WEEKDAYS, holiday_region: "ZZ" })).data.error.code).toBe("INVALID_SCHEDULE");
  });

  test.each([
    ["a set date that is not a date", { except_dates: ["next Tuesday"] }],
    ["a pattern that is not an RRULE", { except_patterns: ["FREQ=SOMETIMES"] }],
    ["a pattern with an end", { except_patterns: ["FREQ=WEEKLY;COUNT=2"] }],
  ])("%s is refused", async (_, extra) => {
    const agent = await agentOnSunday();
    const refused = await saveWith(agent, { rrule: WEEKDAYS, ...extra });
    expect(refused.data.error.code).toBe("INVALID_SCHEDULE");
  });

  test("the server instructions state what a Schedule leaves out, as facts", async () => {
    const agent = await agentOnSunday();
    const instructions = agent.client.getInstructions() ?? "";
    expect(instructions).toMatch(/holiday_region/);
    expect(instructions).not.toMatch(/\b(first|then|step|always call|you should|must call)\b/i);
  });
});
