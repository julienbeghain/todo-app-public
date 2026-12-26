import { ConvexError } from "convex/values";
import type { Auth } from "convex/server";
// The one place that may build public functions: every other module builds them here, through the owner check.
// eslint-disable-next-line no-restricted-imports
import { mutation, query } from "./_generated/server";

/**
 * The owner check: refuses unless the caller's token, checked by the custom JWT provider in auth.config.ts,
 * has the owner's id from the deployment's environment as its subject. A deployment with no OWNER_ID refuses every caller.
 */
async function checkOwner(auth: Auth): Promise<void> {
  const owner = process.env.OWNER_ID;
  const identity = await auth.getUserIdentity();
  if (!owner || identity?.subject !== owner) throw new ConvexError({ code: "NOT_OWNER" });
}

type Handler = (ctx: { auth: Auth }, ...args: unknown[]) => unknown;

/** The function definition with its handler run only after the owner check. */
function ownerChecked<D>(definition: D): D {
  const { handler, ...rest } = (typeof definition === "function" ? { handler: definition } : definition) as { handler: Handler };
  const checked: Handler = async (ctx, ...args) => {
    await checkOwner(ctx.auth);
    return handler(ctx, ...args);
  };
  return { ...rest, handler: checked } as D;
}

/** A public query that only the owner can call. Every public query is built with it. */
export const ownerQuery: typeof query = (definition) => query(ownerChecked(definition));

/** A public mutation that only the owner can call. Every public mutation is built with it. */
export const ownerMutation: typeof mutation = (definition) => mutation(ownerChecked(definition));
