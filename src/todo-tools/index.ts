import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { ConvexError } from "convex/values";
import * as z from "zod/v4";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  OCCURRENCES_PER_ANSWER, OPEN_RANGE_YEARS, TRACE_CALLS_PER_ENTRY, TRACE_CALLS_PER_RESULT, TRACE_GAP_MINUTES, TRACE_PREVIEW, TRACE_VALUE_LIMIT,
} from "../../convex/traceLimits";
import type { BackendPort } from "./backend";
import { SERVER_INSTRUCTIONS } from "./instructions";
import { isValidTimeZone } from "../../convex/time";

export type { BackendPort } from "./backend";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: true };

type Refusal = { code: string; message: string; [detail: string]: unknown };

/** What a tool's `run` gives back: data for the Agent, or a refusal. `tool` turns it into text once. */
type Outcome<D> = { data: D } | { refusal: Refusal };

const ok = <D>(data: D) => ({ data });

const refusal = (code: string, message: string, detail?: object) => ({ refusal: { code, message, ...detail } });

/**
 * A tool's arguments once `tool` has checked them: where the schema has `timezone` it is an IANA
 * zone name, and where it has `reason` it is a non-empty Reason.
 */
type Checked<A> = Omit<A, "timezone" | "reason"> &
  ("timezone" extends keyof A ? { timezone: string } : unknown) &
  ("reason" extends keyof A ? { reason: string } : unknown);

const TIMEZONE_FIELD = z
  .string()
  .optional()
  .describe("The owner's current IANA time zone, such as Europe/London. Required. Every time in the answer is shown in it.");

/**
 * A value as the Trace keeps it: as JSON carries it, the form the Agent receives (Convex refuses
 * undefined inside a list; JSON makes it null). A value over TRACE_VALUE_LIMIT is kept as its size and a preview.
 */
function stored(value: unknown): unknown {
  const text = JSON.stringify(value) ?? "null";
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= TRACE_VALUE_LIMIT) return JSON.parse(text);
  // A cut inside a multi-byte character decodes to U+FFFD: drop it, so the preview is a prefix of the text.
  const preview = new TextDecoder().decode(bytes.subarray(0, TRACE_PREVIEW)).replace(/\uFFFD$/, "");
  return { truncated: true, bytes: bytes.length, preview };
}

/** The message for each code the store refuses a change with. */
const STORE_REFUSALS: Record<string, string> = {
  UNKNOWN_TODO: "An id matches no Todo.",
  INVALID_TODO: "A Todo in the batch is invalid.",
  INVALID_DUE: "A due date is invalid.",
  INVALID_SCHEDULE: "A Schedule is invalid.",
  OCCURRENCE_NOT_DELETABLE: "An Occurrence cannot be deleted.",
  INVALID_TIMEZONE: "`timezone` is required and must be an IANA zone name such as Europe/London.",
  INVALID_SINCE: "`since` must be an ISO 8601 instant with Z or a UTC offset.",
  INVALID_LIMIT: "`limit` must be from 1 to 200.",
};

const SNAKE_CASE: Record<string, string> = { keptAsTodos: "kept_as_todos", recurrenceId: "recurrence_id", originalDate: "original_date", skipCondition: "skip_condition" };

/** A Todo, Occurrence or Recurrence as the Agent reads it: the fields the store names in camel case, in snake case. */
function present<T extends object>(item: T) {
  return Object.fromEntries(Object.entries(item).map(([key, value]) => [SNAKE_CASE[key] ?? key, value]));
}

/** A refusal with the store's own code and detail, for an error the store raised; any other error is rethrown. */
function storeRefusal(error: unknown, consequence: string) {
  if (!(error instanceof ConvexError)) throw error;
  const { code, problem, ...detail } = error.data as { code: string; problem?: string };
  const message = problem ?? STORE_REFUSALS[code] ?? "The store refused the change.";
  return refusal(code, `${message} ${consequence}`.trim(), detail);
}

/** Where a change comes from: the tool call that made it, which leads to its Trace. */
type Origin = { call: Id<"traceCalls"> };

/** The Agent is the only actor that reaches the store through the tools. */
const ACTOR = "agent" as const;

/**
 * The Todo tools: the MCP server the Agent uses. It is given its backend and never
 * creates one. Each tool call is kept with the Claude client that made it, the OAuth client id
 * in the request's auth info; a read groups one client's calls into Traces (ADR-0007).
 *
 * Every tool is registered through `tool`, which records the call in the Trace.
 * Every Todo change goes through the store's change recorder, which writes Activity.
 */
export function createTodoServer({ backend }: { backend: BackendPort }): McpServer {
  const server = new McpServer(
    { name: "todo", version: "0.1.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );

  /**
   * Registers a tool whose every call is kept with its Claude client: input, then the result or the
   * error, with the time. The SDK advertises `inputSchema` to the Agent but passes every input
   * through, so a call the schema refuses gets an INVALID_INPUT refusal here and is kept too.
   * Where the schema has `reason` or `timezone`, `tool` refuses a call without a valid one, so
   * `run` gets them checked. `traced` is what the Trace keeps of a result, the whole result by default.
   */
  function tool<S extends z.ZodObject, D>(
    name: string,
    config: {
      title: string;
      description: string;
      inputSchema: S;
      annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
      _meta?: Record<string, unknown>;
    },
    run: (args: Checked<z.infer<S>>, origin: Origin) => Promise<Outcome<D>>,
    { traced }: { traced?: (data: D) => unknown } = {},
  ) {
    const runChecked = async (input: unknown, origin: Origin): Promise<Outcome<D>> => {
      const parsed = config.inputSchema.safeParse(input);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) => `\`${issue.path.join(".") || "input"}\`: ${issue.message}.`);
        return refusal("INVALID_INPUT", `${issues.join(" ")} Nothing was done.`);
      }
      // The schema is generic here, so its two checked fields are read untyped and `run` gets them as `Checked`.
      const args = parsed.data as Record<string, unknown>;
      const shape = config.inputSchema.shape;
      if ("reason" in shape && (typeof args.reason !== "string" || args.reason.trim() === "")) {
        return refusal("REASON_REQUIRED", "A Reason is required for every write.");
      }
      if ("timezone" in shape && (typeof args.timezone !== "string" || !isValidTimeZone(args.timezone))) {
        return refusal("INVALID_TIMEZONE", "`timezone` is required and must be an IANA zone name such as Europe/London.");
      }
      return run(args as Checked<z.infer<S>>, origin);
    };

    // The SDK cannot infer the handler's types through a generic schema, so the handler is cast once, here.
    const handler = async (raw: unknown, ctx: { http?: { authInfo?: AuthInfo } }): Promise<ToolResult> => {
      const at = Date.now();
      // The /mcp endpoint signs every request in, and gives it the token's client id.
      const client = ctx.http?.authInfo?.clientId;
      if (!client) throw new Error("A tool call needs the Claude client of its sign-in.");
      const input = raw ?? {};
      // The call is written before it runs, so a change it makes can name it.
      const call = await backend.mutation(api.traces.startCall, { client, tool: name, input: stored(input), at });
      // A failed finish leaves the call without a result, but never fails the call: its change may have committed.
      const finish = (ending: { result: unknown } | { error: unknown }) =>
        backend.mutation(api.traces.finishCall, { call, ...ending }).catch((error) => {
          console.error(`Could not finish ${name} call ${call} in its Trace:`, error);
        });
      let outcome: Outcome<D>;
      try {
        outcome = await runChecked(input, { call });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await finish({ error: stored({ message }) });
        throw error;
      }
      if ("refusal" in outcome) {
        const refused = { error: outcome.refusal };
        await finish({ error: stored(refused) });
        return { content: [{ type: "text", text: JSON.stringify(refused) }], isError: true };
      }
      await finish({ result: stored(traced ? traced(outcome.data) : outcome.data) });
      return { content: [{ type: "text", text: JSON.stringify(outcome.data) }] };
    };
    // Advertise the schema unchanged; accept every input, for the handler to check. This relies on
    // the SDK listing `~standard.jsonSchema` and calling `~standard.validate`: tests/activity.test.ts checks both.
    const advertised = {
      "~standard": { ...config.inputSchema["~standard"], validate: (value: unknown) => ({ value }) },
    };
    server.registerTool(name, { ...config, inputSchema: advertised }, handler as never);
  }

  tool(
    "save_todos",
    {
      title: "Save Todos",
      description:
        "Creates and updates Todos in one transaction: all are saved or none. Creates only what the owner asked to save or said yes to: anything else the owner mentions or the Agent notices is offered, not saved. An entry without `id` creates a Todo and needs a `title`. An entry with `id` updates only the fields it carries and leaves the rest as they were; `null` for `notes`, `source` or `due` clears that field, and an empty `labels` list clears the Labels. An unknown id refuses the whole batch. An entry with `schedule` creates a Recurrence instead of a Todo; with an existing Todo `id` it turns that Todo into a Recurrence, and the Todo becomes its first Occurrence (keeping its Status, notes and Activity), with no duplicate on the first date. An entry whose `id` is an Occurrence id (from find_todos) changes only that Occurrence: its `status`, `notes` or `due` time. Every other field of an Occurrence comes from its Recurrence. Every call needs a Reason. Returns the saved Todos as find_todos shows them, with times in `timezone`.",
      inputSchema: z.object({
        timezone: TIMEZONE_FIELD,
        reason: z.string().optional().describe("The Reason for the change. Required and non-empty."),
        todos: z
          .array(
            z.object({
              id: z.string().optional().describe("The id of the Todo to update. Leave out to create a Todo."),
              title: z.string().nullable().optional().describe("What is to be done. Required to create a Todo. Cannot be cleared."),
              status: z.enum(["open", "done", "dropped"]).nullable().optional().describe("Cannot be cleared."),
              labels: z
                .array(z.string())
                .optional()
                .describe("Labels for the Todo. Replaces the Todo's Labels; an empty list clears them. A Label not yet in use is created; names match case-insensitively."),
              notes: z.string().nullable().optional().describe("null clears the notes."),
              source: z.string().nullable().optional().describe("Where the Todo came from, such as a chat or an email. null clears it."),
              schedule: z
                .object({
                  from: z
                    .string()
                    .optional()
                    .describe("Only on a Recurrence id: YYYY-MM-DD, after the first date. The Schedule changes from this date on, and earlier dates keep the Schedule they had. Without it, the current Schedule is replaced, which changes its end (COUNT or UNTIL); to stop a Recurrence, set an UNTIL on or after its last wanted date. A stored Occurrence the new Schedule no longer gives stays as a one-off Todo on its date, listed in `kept_as_todos`."),
                  rrule: z.string().describe("The Schedule as one iCalendar RRULE (RFC 5545), such as FREQ=WEEKLY;BYDAY=SA. FREQ is DAILY, WEEKLY, MONTHLY or YEARLY. The end is part of it (COUNT or UNTIL, not both); leave both out to never end."),
                  counts_from: z
                    .enum(["fixed_dates", "last_done"])
                    .optional()
                    .describe("How the Schedule counts. fixed_dates (the default): the dates the RRULE gives from the first date, such as every Saturday. last_done: the RRULE's frequency and interval count from the date the last Occurrence was Done, such as 3 months after the filter was last cleaned; only one Occurrence is open, due that long after the last Done, and due today when that date has passed."),
                  except_dates: z.array(z.string()).optional().describe("Dates the Schedule leaves out, each YYYY-MM-DD. A left-out date does not extend a COUNT."),
                  except_patterns: z
                    .array(z.string())
                    .optional()
                    .describe("Calendar patterns the Schedule leaves out, each one RRULE line with no COUNT or UNTIL, such as FREQ=WEEKLY;BYDAY=FR or FREQ=MONTHLY;BYMONTHDAY=1."),
                  holiday_region: z
                    .string()
                    .optional()
                    .describe("An ISO 3166-2 region code, such as GB-ENG, GB-SCT, GB-WLS, GB-NIR or BE. The Schedule leaves out that region's public and bank holidays. An unknown code refuses the batch."),
                })
                .optional()
                .describe("Makes the entry a Recurrence. Needs `title` and `due`, the first date, and no `id`. The returned Recurrence has its own id; find_todos returns its Occurrences."),
              skip_condition: z
                .string()
                .nullable()
                .optional()
                .describe("Only for a Recurrence (an entry with `schedule`, or whose `id` is a Recurrence id). A fact about the owner's life under which its Occurrences are dropped, such as \"skip when travelling\", in the owner's words. null clears it."),
              due: z
                .object({
                  date: z.string().describe("The local date, YYYY-MM-DD."),
                  time: z.string().optional().describe("The local time, HH:MM. Leave out for a date with no time."),
                  kind: z.string().optional().describe("zoned or floating. Required with a time."),
                  zone: z.string().optional().describe("The anchor IANA zone of a Zoned time. Defaults to `timezone`. Not for a Floating time."),
                })
                .nullable()
                .optional()
                .describe("When the Todo is due. A date, with an optional Zoned or Floating time. Times are stored as entered. null clears the due date."),
            }),
          )
          .min(1),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ timezone, reason, todos }, origin) => {
      const checked = [];
      for (const [index, { title, status, skip_condition: skipCondition, ...rest }] of todos.entries()) {
        if (title === null || status === null) {
          const field = title === null ? "title" : "status";
          return refusal("INVALID_TODO", `\`${field}\` cannot be cleared. Nothing was saved.`, { index, field });
        }
        checked.push({ ...rest, title, status, skipCondition });
      }
      try {
        const saved = await backend.mutation(api.todos.save, { actor: ACTOR, reason, ...origin, timezone, todos: checked });
        // A Recurrence whose Schedule changed lists the Occurrences it kept as one-off Todos.
        return ok({
          todos: saved.map((item) => {
            const shown = present(item) as Record<string, unknown>;
            if ("keptAsTodos" in item) {
              const { kept_as_todos: kept, ...rest } = shown;
              return { ...rest, kept_as_todos: (kept as object[]).map(present) };
            }
            return shown;
          }),
        });
      } catch (error) {
        return storeRefusal(error, "Nothing was saved.");
      }
    },
  );

  tool(
    "delete_todos",
    {
      title: "Delete Todos",
      description:
        "Permanently removes Todos and Recurrences, all or none; a Recurrence id removes the Recurrence and its stored Occurrences (its Done and Dropped history too), and Todos kept from it stay. An unknown id or an Occurrence id refuses the whole call (save an Occurrence as dropped instead). Returns each deleted Todo as stored, with its due time as entered. Needs the owner's approval. To stop a Todo without erasing it, save it as dropped instead; delete only mistakes and duplicates. Every call needs a Reason. Each Activity entry keeps the Todo's last value.",
      inputSchema: z.object({
        reason: z.string().optional().describe("The Reason for the change. Required and non-empty."),
        ids: z.array(z.string()).min(1).describe("Ids of the Todos to delete."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      // Claude Code ignores destructiveHint; this flag forces the owner prompt, even for an allowed tool.
      _meta: { "anthropic/requiresUserInteraction": true },
    },
    async ({ reason, ids }, origin) => {
      try {
        return ok({ deleted: (await backend.mutation(api.todos.remove, { actor: ACTOR, reason, ...origin, ids })).map(present) });
      } catch (error) {
        return storeRefusal(error, "Nothing was deleted.");
      }
    },
  );

  tool(
    "find_todos",
    {
      title: "Find Todos",
      description:
        "Returns Todos with the given `status` (default open) whose title or notes contain every word of `text` (case-insensitive) and whose id is in `ids`. `due` keeps only Todos due in a date range, judged in `timezone`, or the open Todos that are overdue: due moment passed. Every filter given must match. Done and dropped Todos are returned only when that status is asked for. Open Occurrences of Recurrences are returned in the same list, each with an `id` of the form `<recurrence id>:<YYYY-MM-DD>` and its `recurrence_id` and `original_date`: with a `due` range, every Occurrence in it (an open end reads " + OPEN_RANGE_YEARS + " years from `from`); with no `due`, each Recurrence's overdue Occurrence and its next one; only the latest missed date of a Recurrence is overdue, and the `overdue` value of `due` returns it. The `missed` status returns the older missed Occurrences, in a `due` range. An answer holds at most " + OCCURRENCES_PER_ANSWER + " Occurrences, and `occurrences_left_out` counts the rest. Each Zoned time is shown in `timezone` with its anchor zone; each Floating time is marked floating.",
      inputSchema: z.object({
        timezone: TIMEZONE_FIELD,
        status: z.enum(["open", "done", "dropped", "missed"]).optional().describe("Defaults to open. missed returns the older missed Occurrences of Recurrences; give it a `due` range."),
        text: z.string().optional().describe("Words to find in the title or notes."),
        ids: z.array(z.string()).optional(),
        labels: z.array(z.string()).optional().describe("Only Todos that carry every one of these Labels, matched case-insensitively."),
        has_skip_condition: z
          .literal(true)
          .optional()
          .describe("true returns every Recurrence that has a Skip condition, instead of Todos and Occurrences; `status` and `due` do not apply to them."),
        due: z
          .union([
            z.literal("overdue"),
            z.object({
              from: z.string().optional().describe("First date, YYYY-MM-DD, inclusive."),
              to: z.string().optional().describe("Last date, YYYY-MM-DD, inclusive."),
            }),
          ])
          .optional()
          .describe("A due date range in `timezone`, or \"overdue\"."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ timezone, status, text, ids, labels, has_skip_condition, due }) => {
      try {
        const { todos, occurrencesLeftOut } = await backend.query(api.todos.find, {
          status: status ?? "open", text, ids, labels, hasSkipCondition: has_skip_condition, due, now: Date.now(), timezone,
        });
        return ok({
          todos: todos.map(present),
          occurrences_left_out: occurrencesLeftOut,
        });
      } catch (error) {
        return storeRefusal(error, "");
      }
    },
  );

  tool(
    "list_labels",
    {
      title: "List Labels",
      description:
        "Returns every Label in use with its count of open Todos (`open`); a Recurrence counts once for each Label it carries, however many Occurrences it has. Check it before saving a Label, to reuse one instead of creating a near-duplicate. A Label whose Todos are all done, dropped or deleted stays listed with a count of 0.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => ok({ labels: await backend.query(api.todos.listLabels, {}) }),
  );

  tool(
    "find_activity",
    {
      title: "Find Activity",
      description:
        `Returns Activity entries, newest first: who changed a Todo, the change kind (created, updated or deleted), the value before and after (due times shown in \`timezone\`), the Reason, and the Trace that made the change. A Trace is the record of the tool calls one Claude client made with no gap over ${TRACE_GAP_MINUTES} minutes between them: its \`id\` is the id of its first call, \`started_at\` is that call's time, and \`session_id\` is the Claude client's id. An entry's Trace shows its latest ${TRACE_CALLS_PER_ENTRY} tool calls up to and including the one that made the change; \`calls_left_out\` counts the earlier calls of that Trace not shown. One answer shows at most ${TRACE_CALLS_PER_RESULT} calls in all; once they are used, older entries show none. A call marked \`unfinished\` has no result yet: it was still running, or its result could not be kept. A call's input or result over ${TRACE_VALUE_LIMIT / 1024} KB is shown as its size and its first ${TRACE_PREVIEW / 1024} KB (\`truncated\`, \`bytes\`, \`preview\`). Times are shown in \`timezone\`. Filter by \`todo_id\` and by \`since\` (an ISO 8601 instant with Z or a UTC offset). \`limit\` defaults to 20, at most 200.`,
      inputSchema: z.object({
        timezone: TIMEZONE_FIELD,
        todo_id: z.string().optional(),
        since: z.string().optional().describe("Only entries at or after this instant, such as 2026-11-28T09:00:00Z."),
        limit: z.number().int().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ timezone, todo_id, since, limit }) => {
      let entries;
      try {
        entries = await backend.query(api.activity.find, { todoId: todo_id, since, limit: limit ?? 20, timezone });
      } catch (error) {
        return storeRefusal(error, "");
      }
      return ok({
        timezone,
        activity: entries.map((entry) => ({
          id: entry.id,
          todo_id: entry.todoId,
          actor: entry.actor,
          kind: entry.kind,
          before: entry.before && present(entry.before),
          after: entry.after && present(entry.after),
          reason: entry.reason,
          at: entry.at,
          trace: entry.trace && {
            id: entry.trace.id,
            session_id: entry.trace.clientId,
            started_at: entry.trace.startedAt,
            calls: entry.trace.calls.map((call) => ({
              tool: call.tool,
              input: call.input,
              result: call.result,
              error: call.error,
              unfinished: call.unfinished,
              at: call.at,
            })),
            calls_left_out: entry.trace.callsLeftOut,
          },
        })),
      });
    },
    // Each result holds whole Traces, earlier find_activity results included: keep only the entry ids.
    { traced: ({ activity }) => ({ activity: activity.map((entry) => entry.id) }) },
  );

  return server;
}
