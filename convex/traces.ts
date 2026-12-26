import { v } from "convex/values";
import { ownerMutation } from "./owner";

/** Starts one tool call of a Claude client, read or write, with its input and the time it started. */
export const startCall = ownerMutation({
  args: { client: v.string(), tool: v.string(), input: v.any(), at: v.number() },
  handler: async (ctx, call) => await ctx.db.insert("traceCalls", call),
});

/** Ends a tool call with its result or its error. */
export const finishCall = ownerMutation({
  args: { call: v.id("traceCalls"), result: v.optional(v.any()), error: v.optional(v.any()) },
  handler: async (ctx, { call, ...outcome }) => {
    await ctx.db.patch(call, outcome);
  },
});
