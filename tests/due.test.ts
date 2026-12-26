/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, test, vi } from "vitest";
import { connectAgent } from "./agent";

afterEach(() => vi.useRealTimers());

type Due = Record<string, string>;

async function saveDue(due: Due, timezone = "Europe/London") {
  const agent = await connectAgent();
  const saved = await agent.call("save_todos", { timezone, reason: "Seed", todos: [{ title: "Thing", due }] });
  return { agent, saved };
}

async function dueIn(agent: Awaited<ReturnType<typeof connectAgent>>, timezone: string) {
  return (await agent.call("find_todos", { timezone })).data.todos[0].due;
}

describe("a Zoned time", () => {
  test("anchored at 10:00 in Europe/London shows as 11:00 in Europe/Brussels and states its anchor", async () => {
    const { agent } = await saveDue({ date: "2026-01-12", time: "10:00", kind: "zoned", zone: "Europe/London" });

    expect(await dueIn(agent, "Europe/Brussels")).toEqual({
      date: "2026-01-12",
      time: "11:00",
      kind: "zoned",
      zone: "Europe/Brussels",
      anchor_zone: "Europe/London",
    });
    expect(await dueIn(agent, "Europe/London")).toMatchObject({ time: "10:00", anchor_zone: "Europe/London" });
  });

  test("the date moves with the hour when the zone is on the other side of midnight", async () => {
    const { agent } = await saveDue({ date: "2026-01-10", time: "23:30", kind: "zoned", zone: "Europe/London" });
    expect(await dueIn(agent, "Europe/Brussels")).toMatchObject({ date: "2026-01-11", time: "00:30" });
  });

  test.each([
    ["before the UK clocks go forward", "2026-03-02", "19:00"],
    ["after the UK clocks go forward", "2026-03-30", "18:00"],
  ])("anchored at 10:00 in London shows the right Tokyo hour %s", async (_, date, tokyo) => {
    const { agent } = await saveDue({ date, time: "10:00", kind: "zoned", zone: "Europe/London" });
    expect(await dueIn(agent, "Asia/Tokyo")).toMatchObject({ time: tokyo });
  });

  test.each([
    ["before New York's clocks go forward", "2026-03-02", "05:00"],
    ["after New York's clocks go forward", "2026-03-16", "06:00"],
  ])("anchored at 10:00 in London shows the right New York hour %s", async (_, date, newYork) => {
    const { agent } = await saveDue({ date, time: "10:00", kind: "zoned", zone: "Europe/London" });
    expect(await dueIn(agent, "America/New_York")).toMatchObject({ time: newYork });
  });

  test("saved with no zone is anchored in the request's timezone, and saves show it so", async () => {
    const { agent, saved } = await saveDue({ date: "2026-01-12", time: "10:00", kind: "zoned" }, "Europe/Brussels");

    expect(saved.data.todos[0].due).toMatchObject({ time: "10:00", anchor_zone: "Europe/Brussels" });
    expect(await dueIn(agent, "Europe/London")).toMatchObject({ time: "09:00", anchor_zone: "Europe/Brussels" });
  });
});

describe("a Floating time", () => {
  test("of 08:00 shows as 08:00 in every zone and is marked floating", async () => {
    const { agent } = await saveDue({ date: "2026-01-12", time: "08:00", kind: "floating" });

    for (const zone of ["Europe/London", "Europe/Brussels", "Asia/Tokyo", "America/New_York"]) {
      expect(await dueIn(agent, zone)).toEqual({ date: "2026-01-12", time: "08:00", kind: "floating" });
    }
  });
});

describe("a Floating time asked in London and in Brussels", () => {
  test("of 08:00 shows as 08:00 in Europe/London and as 08:00 in Europe/Brussels", async () => {
    const { agent } = await saveDue({ date: "2026-01-12", time: "08:00", kind: "floating" });

    expect(await dueIn(agent, "Europe/London")).toMatchObject({ time: "08:00", kind: "floating" });
    expect(await dueIn(agent, "Europe/Brussels")).toMatchObject({ time: "08:00", kind: "floating" });
  });
});

describe("a due date with no time", () => {
  test("shows no time in any zone", async () => {
    const { agent } = await saveDue({ date: "2026-01-16" });

    for (const zone of ["Europe/London", "Asia/Tokyo"]) {
      expect(await dueIn(agent, zone)).toEqual({ date: "2026-01-16" });
    }
  });
});

describe("a due date that is refused", () => {
  test.each([
    ["a date that does not exist", { date: "2026-02-30" }],
    ["a time that does not exist", { date: "2026-01-12", time: "25:00", kind: "floating" }],
    ["a time with no kind", { date: "2026-01-12", time: "10:00" }],
    ["a zone that does not exist", { date: "2026-01-12", time: "10:00", kind: "zoned", zone: "Mars/Olympus" }],
    ["a Floating time with a zone", { date: "2026-01-12", time: "10:00", kind: "floating", zone: "Europe/London" }],
  ])("%s refuses the batch and saves nothing", async (_, due) => {
    const agent = await connectAgent();

    const saved = await agent.call("save_todos", {
      reason: "Seed",
      todos: [{ title: "Fine" }, { title: "Bad due", due }],
    });

    expect(saved.isError).toBe(true);
    expect(saved.data.error.code).toBe("INVALID_DUE");
    expect((await agent.call("find_todos", {})).data.todos).toEqual([]);
  });
});

describe("updating a due date", () => {
  test("changes only the due date, and a later update of the title keeps it", async () => {
    const agent = await connectAgent();
    const [todo] = (
      await agent.call("save_todos", {
        reason: "Seed",
        todos: [{ title: "Thing", notes: "Notes", due: { date: "2026-01-12", time: "10:00", kind: "floating" } }],
      })
    ).data.todos;

    await agent.call("save_todos", { reason: "Move it", todos: [{ id: todo.id, due: { date: "2026-01-13" } }] });
    await agent.call("save_todos", { reason: "Rename", todos: [{ id: todo.id, title: "Renamed" }] });

    const [found] = (await agent.call("find_todos", {})).data.todos;
    expect(found).toMatchObject({ title: "Renamed", notes: "Notes", due: { date: "2026-01-13" } });
  });
});

describe("finding Todos by a due range", () => {
  async function agentWithDues() {
    const agent = await connectAgent();
    await agent.call("save_todos", {
      reason: "Seed",
      todos: [
        { title: "Late London evening", due: { date: "2026-01-10", time: "23:30", kind: "zoned", zone: "Europe/London" } },
        { title: "Floating habit", due: { date: "2026-01-11", time: "08:00", kind: "floating" } },
        { title: "Date only", due: { date: "2026-01-11" } },
        { title: "Next week", due: { date: "2026-01-20" } },
        { title: "No due" },
      ],
    });
    return agent;
  }
  const titles = (r: any) => r.data.todos.map((t: { title: string }) => t.title).sort();

  test("returns only the Todos due in the range, judged in the passed zone", async () => {
    const agent = await agentWithDues();
    const range = { due: { from: "2026-01-11", to: "2026-01-11" } };

    expect(titles(await agent.call("find_todos", { timezone: "Europe/Brussels", ...range }))).toEqual([
      "Date only",
      "Floating habit",
      "Late London evening",
    ]);
    expect(titles(await agent.call("find_todos", { timezone: "Europe/London", ...range }))).toEqual([
      "Date only",
      "Floating habit",
    ]);
  });

  test("an open-ended range has only one bound", async () => {
    const agent = await agentWithDues();
    expect(titles(await agent.call("find_todos", { timezone: "Europe/London", due: { from: "2026-01-12" } }))).toEqual([
      "Next week",
    ]);
    expect(titles(await agent.call("find_todos", { timezone: "Europe/London", due: { to: "2026-01-10" } }))).toEqual([
      "Late London evening",
    ]);
  });

  test("a range with a bad date is refused", async () => {
    const agent = await agentWithDues();
    const refused = await agent.call("find_todos", { due: { from: "tomorrow" } });
    expect(refused.isError).toBe(true);
    expect(refused.data.error.code).toBe("INVALID_DUE");
  });
});

describe("overdue Todos", () => {
  test("are the open Todos whose due moment has passed in the passed zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-12T12:00:00Z")); // 12:00 in London, 13:00 in Brussels
    const agent = await connectAgent();
    const saved = await agent.call("save_todos", {
      reason: "Seed",
      todos: [
        { title: "Zoned past", due: { date: "2026-01-12", time: "10:00", kind: "zoned", zone: "Europe/London" } },
        { title: "Zoned future", due: { date: "2026-01-12", time: "13:00", kind: "zoned", zone: "Europe/London" } },
        { title: "Floating 12:30", due: { date: "2026-01-12", time: "12:30", kind: "floating" } },
        { title: "Yesterday", due: { date: "2026-01-11" } },
        { title: "Today", due: { date: "2026-01-12" } },
        { title: "No due" },
        { title: "Done and past", due: { date: "2026-01-01" } },
      ],
    });
    await agent.call("save_todos", {
      reason: "Finished",
      todos: [{ id: saved.data.todos[6].id, status: "done" }],
    });
    const overdue = async (timezone: string) =>
      ((await agent.call("find_todos", { timezone, due: "overdue" })).data.todos as { title: string }[])
        .map((t) => t.title)
        .sort();

    expect(await overdue("Europe/London")).toEqual(["Yesterday", "Zoned past"]);
    expect(await overdue("Europe/Brussels")).toEqual(["Floating 12:30", "Yesterday", "Zoned past"]);
  });

  test("a date with no time becomes overdue once the whole day has passed in the passed zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-12T23:30:00Z")); // still the 12th in London, the 13th in Brussels
    const agent = await connectAgent();
    await agent.call("save_todos", { reason: "Seed", todos: [{ title: "Today", due: { date: "2026-01-12" } }] });

    const overdue = async (timezone: string) =>
      (await agent.call("find_todos", { timezone, due: "overdue" })).data.todos.length;
    expect(await overdue("Europe/London")).toBe(0);
    expect(await overdue("Europe/Brussels")).toBe(1);
  });
});

describe("the timezone", () => {
  test.each([
    ["missing", undefined],
    ["empty", ""],
    ["invalid", "Mars/Olympus"],
  ])("a %s timezone is refused by every tool that returns times", async (_, timezone) => {
    const agent = await connectAgent();

    for (const [tool, args] of [
      ["find_todos", {}],
      ["save_todos", { reason: "Seed", todos: [{ title: "Thing" }] }],
      ["find_activity", {}],
    ] as const) {
      const refused = await agent.call(tool, { timezone, ...args });
      expect(refused.isError, tool).toBe(true);
      expect(refused.data.error.code, tool).toBe("INVALID_TIMEZONE");
    }
    expect((await agent.call("find_todos", {})).data.todos).toEqual([]);
  });

  test("a refusal is kept in the Trace", async () => {
    const agent = await connectAgent();
    await agent.call("find_todos", { timezone: "Mars/Olympus" });
    await agent.call("save_todos", { reason: "Seed", todos: [{ title: "Thing" }] });

    const [entry] = (await agent.call("find_activity", {})).data.activity;
    expect(entry.trace.calls[0]).toMatchObject({ tool: "find_todos", error: { error: { code: "INVALID_TIMEZONE" } } });
  });
});

describe("Activity", () => {
  test("shows a due time in the passed zone, with its anchor", async () => {
    const { agent } = await saveDue({ date: "2026-01-12", time: "10:00", kind: "zoned", zone: "Europe/London" });

    const [entry] = (await agent.call("find_activity", { timezone: "Europe/Brussels" })).data.activity;

    expect(entry.after.due).toMatchObject({ time: "11:00", anchor_zone: "Europe/London" });
  });
});

describe("server instructions", () => {
  test("define Zoned time and Floating time as facts", async () => {
    const agent = await connectAgent();
    const instructions = agent.client.getInstructions() ?? "";

    expect(instructions).toMatch(/A Zoned time is/);
    expect(instructions).toMatch(/A Floating time is/);
    expect(instructions).toMatch(/timezone/);
  });
});
