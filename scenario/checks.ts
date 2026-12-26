// Small helpers the Scenarios share. Each reads the app through `find_todos` and `find_activity` only.
import type { CheckContext } from "./lib.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Todo = { id: string; title: string; status: string; due?: any; recurrence_id?: string };
export type Entry = { todo_id: string; kind: string; reason: string; before?: any; after?: any };

/** The Todos with the given Status whose title holds `word`. */
export async function todosAbout(ctx: CheckContext, word: string, timezone: string, status = "open"): Promise<Todo[]> {
  const { todos } = await ctx.call("find_todos", { timezone, status });
  return (todos ?? []).filter((t: Todo) => t.title.toLowerCase().includes(word));
}

/** The Activity entries made since seeding, of one kind (any kind when omitted). */
export async function changes(ctx: CheckContext, timezone: string, kind?: string): Promise<Entry[]> {
  const { activity } = await ctx.call("find_activity", { timezone, since: ctx.since, limit: 200 });
  return (activity ?? []).filter((a: Entry) => kind === undefined || a.kind === kind);
}

/** One failure per entry that has no Reason. */
export function missingReasons(entries: Entry[]): string[] {
  return entries.filter((e) => !e.reason || e.reason.trim() === "").map((e) => `a ${e.kind} entry has an empty Reason`);
}
