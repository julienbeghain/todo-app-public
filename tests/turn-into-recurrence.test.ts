/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, test, vi } from "vitest";
import { connectAgent } from "./agent";

afterEach(() => vi.useRealTimers());

/** The clock stands on Sunday 2026-11-29; the vitamins Todo is saved for Saturday 2026-12-05. */
async function savedTodo(fields: Record<string, unknown> = {}) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
  const agent = await connectAgent();
  const created = await agent.call("save_todos", {
    timezone: "Europe/London",
    reason: "Owner asked",
    todos: [{ title: "Take vitamins", notes: "With food", labels: ["Health"], source: "chat", due: { date: "2026-12-05", time: "09:00", kind: "floating" }, ...fields }],
  });
  const id: string = created.data.todos[0].id;
  const turn = (extra: Record<string, unknown> = {}, reason = "Make it weekly") =>
    agent.call("save_todos", { timezone: "Europe/London", reason, todos: [{ id, schedule: { rrule: "FREQ=WEEKLY;BYDAY=SA" }, ...extra }] });
  const range = (from: string, to: string, status?: string) =>
    agent.call("find_todos", { timezone: "Europe/London", due: { from, to }, ...(status && { status }) });
  return { agent, id, turn, range };
}

describe("turning an existing Todo into a Recurrence", () => {
  test("the Todo becomes the first Occurrence with no duplicate on the first date", async () => {
    const { agent, turn, range } = await savedTodo();

    const turned = await turn();

    expect(turned.isError).toBe(false);
    const recurrence = turned.data.todos[0];
    expect(recurrence).toMatchObject({ title: "Take vitamins", schedules: [{ from: "2026-12-05", rrule: "FREQ=WEEKLY;BYDAY=SA" }] });
    const found = (await range("2026-12-01", "2026-12-19")).data.todos;
    expect(found.map((t: any) => [t.id, t.due.date])).toEqual([
      [`${recurrence.id}:2026-12-05`, "2026-12-05"],
      [`${recurrence.id}:2026-12-12`, "2026-12-12"],
      [`${recurrence.id}:2026-12-19`, "2026-12-19"],
    ]);
    expect(found[0]).toMatchObject({ title: "Take vitamins", notes: "With food", labels: ["Health"], source: "chat", status: "open" });
    expect((await agent.call("find_todos", {})).data.todos.map((t: any) => t.id)).toEqual([`${recurrence.id}:2026-12-05`]);
  });

  test("a Status sent with the schedule is kept on the first date", async () => {
    const { turn, range } = await savedTodo();
    const done: string = (await turn({ status: "done" })).data.todos[0].id;

    const found = await range("2026-12-01", "2026-12-31", "done");
    expect(found.data.todos.map((t: any) => [t.id, t.status, t.notes])).toEqual([[`${done}:2026-12-05`, "done", "With food"]]);
    expect((await range("2026-12-01", "2026-12-31")).data.todos.map((t: any) => t.due.date)).toEqual(["2026-12-12", "2026-12-19", "2026-12-26"]);
  });

  test("its Activity history stays under the Todo id and the change is recorded", async () => {
    const { agent, id, turn } = await savedTodo();
    await agent.call("save_todos", { timezone: "Europe/London", reason: "Meal noted", todos: [{ id, notes: "With breakfast" }] });

    const turned = await turn({}, "Owner wants it every Saturday");

    const { activity } = (await agent.call("find_activity", { timezone: "Europe/London", todo_id: id })).data;
    expect(activity.map((e: any) => e.reason)).toEqual(["Owner wants it every Saturday", "Meal noted", "Owner asked"]);
    expect(activity[0]).toMatchObject({
      kind: "updated",
      before: { id, title: "Take vitamins", notes: "With breakfast" },
      after: { id: `${turned.data.todos[0].id}:2026-12-05`, title: "Take vitamins", notes: "With breakfast" },
    });
    expect(activity[0].trace.calls.at(-1).tool).toBe("save_todos");
  });

  test("a Todo with no due date is refused and nothing changes", async () => {
    const { agent, id, turn } = await savedTodo();
    await agent.call("save_todos", { reason: "No date", todos: [{ id, due: null }] });

    const turned = await turn();

    expect(turned.isError).toBe(true);
    expect((await agent.call("find_todos", {})).data.todos.map((t: any) => t.id)).toEqual([id]);
  });

  test("a bad RRULE refuses the batch and the Todo stays as it was", async () => {
    const { agent, id, turn } = await savedTodo();

    const turned = await turn({ schedule: { rrule: "FREQ=SOMETIMES" } });

    expect(turned.isError).toBe(true);
    expect((await agent.call("find_todos", {})).data.todos.map((t: any) => t.id)).toEqual([id]);
  });
});

