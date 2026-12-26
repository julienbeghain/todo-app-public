import { ConvexHttpClient } from "convex/browser";
import type { BackendPort } from "../todo-tools/backend";

/**
 * Production adapter for the backend port: a Convex client that calls as the holder of `token`, the request's
 * bearer token. Convex refuses every call without the owner's token (convex/owner.ts).
 */
export function createConvexBackend(token: string | undefined): BackendPort {
  const url = process.env.CONVEX_URL ?? process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) {
    throw new Error("Set CONVEX_URL (or run `pnpm exec convex dev`, which writes NEXT_PUBLIC_CONVEX_URL).");
  }
  return new ConvexHttpClient(url, { auth: token });
}
