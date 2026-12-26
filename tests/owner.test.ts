/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import schema from "../convex/schema";
import { connectAgent } from "./agent";
import { createTestBackend } from "./convex-test-backend";

const modules = import.meta.glob("../convex/**/*.*s");

type Kind = "query" | "mutation" | "action";

/** Every public function the convex/ folder exports, found the way Convex finds them: a function added later is in it. */
async function publicFunctions() {
  const found: { name: string; kind: Kind; args: Validator }[] = [];
  for (const [file, load] of Object.entries(modules)) {
    const modulePath = file.replace(/^\.\.\/convex\//, "").replace(/\.[^.]+$/, "");
    if (modulePath.startsWith("_generated/")) continue;
    for (const [exportName, value] of Object.entries((await load()) as Record<string, unknown>)) {
      const fn = value as { isPublic?: boolean; isQuery?: boolean; isMutation?: boolean; isAction?: boolean; exportArgs?: () => string };
      if (!fn?.isPublic) continue;
      const kind: Kind = fn.isQuery ? "query" : fn.isMutation ? "mutation" : "action";
      found.push({ name: `${modulePath}:${exportName}`, kind, args: JSON.parse(fn.exportArgs!()) });
    }
  }
  return found;
}

// A validator as `exportArgs` and the schema describe it in JSON.
type Validator =
  | { type: "any" | "null" | "string" | "number" | "bigint" | "boolean" | "bytes" | "record" }
  | { type: "literal"; value: unknown }
  | { type: "array"; value: Validator }
  | { type: "union"; value: Validator[] }
  | { type: "object"; value: Record<string, { fieldType: Validator; optional: boolean }> }
  | { type: "id"; tableName: string };

type Store = ReturnType<typeof convexTest>;

/** A table's document validator, as the schema exports it to Convex (`export` is left out of its public type). */
function documentType(table: string): Validator {
  const exported = (schema as unknown as { export(): string }).export();
  const tables: { tableName: string; documentType: Validator }[] = JSON.parse(exported).tables;
  return tables.find((t) => t.tableName === table)!.documentType;
}

/** The smallest value the validator accepts: required fields only, empty lists, and ids of rows inserted for it. */
async function smallest(t: Store, validator: Validator): Promise<unknown> {
  switch (validator.type) {
    case "any":
    case "null":
      return null;
    case "string":
      return "";
    case "number":
      return 0;
    case "bigint":
      return BigInt(0);
    case "boolean":
      return false;
    case "bytes":
      return new ArrayBuffer(0);
    case "record":
      return {};
    case "literal":
      return validator.value;
    case "array":
      return [];
    case "union":
      return smallest(t, validator.value[0]);
    case "object": {
      const value: Record<string, unknown> = {};
      for (const [field, { fieldType, optional }] of Object.entries(validator.value)) {
        if (!optional) value[field] = await smallest(t, fieldType);
      }
      return value;
    }
    case "id": {
      const table = validator.tableName as keyof typeof schema.tables;
      const row = (await smallest(t, documentType(table))) as never;
      return t.run((ctx) => ctx.db.insert(table, row));
    }
  }
}

/** The error a call throws, or null when it returns. */
async function errorOf(t: Store, kind: Kind, name: string, args: unknown): Promise<unknown> {
  // The reference is built from the name, so its type is unknown to `t`.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = t[kind] as (fn: any, args: unknown) => Promise<unknown>;
  try {
    await call(makeFunctionReference(name), args);
    return null;
  } catch (error) {
    return error;
  }
}

const refusedAsNotOwner = (error: unknown) => (error as { data?: { code?: string } } | null)?.data?.code === "NOT_OWNER";

describe("the owner check", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("finds every public function the Todo tools use", async () => {
    const names = (await publicFunctions()).map((fn) => fn.name);
    expect(names).toEqual(
      expect.arrayContaining(["todos:save", "todos:remove", "todos:find", "todos:listLabels", "activity:find", "traces:startCall", "traces:finishCall"]),
    );
  });

  it("refuses a caller with no identity and a caller with another subject, on every public function", async () => {
    for (const { name, kind, args } of await publicFunctions()) {
      const t = convexTest(schema, modules);
      const valid = await smallest(t, args);
      expect(refusedAsNotOwner(await errorOf(t, kind, name, valid)), `${name} with no identity`).toBe(true);
      const stranger = t.withIdentity({ subject: "someone-else" }) as Store;
      expect(refusedAsNotOwner(await errorOf(stranger, kind, name, valid)), `${name} with another subject`).toBe(true);
      // The same arguments pass the check for the owner, so the refusals above come from the check alone.
      const owner = t.withIdentity({ subject: process.env.OWNER_ID }) as Store;
      expect(refusedAsNotOwner(await errorOf(owner, kind, name, valid)), `${name} for the owner`).toBe(false);
    }
  });

  it("refuses even the owner's subject when the deployment has no owner's id", async () => {
    const owner = process.env.OWNER_ID!;
    vi.stubEnv("OWNER_ID", undefined);
    for (const { name, kind, args } of await publicFunctions()) {
      const t = convexTest(schema, modules);
      const valid = await smallest(t, args);
      expect(refusedAsNotOwner(await errorOf(t.withIdentity({ subject: owner }) as Store, kind, name, valid)), name).toBe(true);
    }
  });
});

describe("the Todo tools on a store that refuses the caller", () => {
  it("answer with an error, not data", async () => {
    const agent = await connectAgent({ backend: createTestBackend({ identity: null }) });
    const result = await agent.call("find_todos", {});
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.data)).toMatch(/NOT_OWNER/);
  });
});
