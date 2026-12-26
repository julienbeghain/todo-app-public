/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import type { UserIdentity } from "convex/server";
import schema from "../convex/schema";
import type { BackendPort } from "../src/todo-tools/backend";

const modules = import.meta.glob("../convex/**/*.*s");

/**
 * Test adapter for the backend port: the Convex functions run in-process on a fresh in-memory database.
 * The caller is the owner (OWNER_ID, set in vitest.config.ts) unless another identity, or `null` for none, is given.
 */
export function createTestBackend({ identity = { subject: process.env.OWNER_ID! } }: { identity?: Partial<UserIdentity> | null } = {}): BackendPort {
  const store = convexTest(schema, modules);
  const t = identity === null ? store : store.withIdentity(identity);
  return {
    // convex-test's `t` matches the port at runtime but not in its types, hence the casts.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    query: (fn, ...args) => (t.query as any)(fn, ...args),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mutation: (fn, ...args) => (t.mutation as any)(fn, ...args),
  };
}
