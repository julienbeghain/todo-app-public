import type {
  FunctionReference,
  FunctionReturnType,
  OptionalRestArgs,
} from "convex/server";

/**
 * The seam between the Todo tools and the store. The Todo tools are given a backend
 * and never create one. Adapters: `ConvexHttpClient` (local deployment, see
 * `src/backend/convex-http.ts`) and the convex-test adapter in `tests/`.
 */
export interface BackendPort {
  query<Q extends FunctionReference<"query">>(
    fn: Q,
    ...args: OptionalRestArgs<Q>
  ): Promise<FunctionReturnType<Q>>;
  mutation<M extends FunctionReference<"mutation">>(
    fn: M,
    ...args: OptionalRestArgs<M>
  ): Promise<FunctionReturnType<M>>;
}
