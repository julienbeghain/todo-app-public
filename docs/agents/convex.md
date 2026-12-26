# Convex facts

Facts about Convex in this repo that no config shows. Checked against `convex` 1.51.0 and `convex-test` 0.0.75.

## Generated files

`npx convex codegen` fails offline: it needs a deployment and auth. `npx convex dev` pushes the checkout's `convex/` code to the owner's deployment (port 3210), so never run it to regenerate files, nor from a worktree or a branch other than `main`.
- **New table:** no change. `convex/_generated/dataModel.d.ts` derives from `convex/schema.ts`.
- **New module** `convex/foo.ts`: edit `convex/_generated/api.d.ts` by hand, in alphabetical order, in two places: `import type * as foo from "../foo.js";` and `foo: typeof foo;` inside `ApiFromModules<{ ... }>`. `api.js` needs no change. `pnpm typecheck` fails on `api.foo.*` until this is done.
- `convex-test` needs nothing generated: the tests load `convex/**` by glob.

## Running the app

To use the app, run `npx convex dev` and then `pnpm dev`, both from the main checkout on `main`, with `convex/` unchanged from `origin/main` (`git diff --quiet origin/main -- convex` exits 0). Both keep running: start them in the background. The MCP server is then on `http://localhost:3100/mcp`. `pnpm dev` stops at start-up, naming the setting, until `.env.local` holds the sign-in settings (see below).

## Who Convex lets in

Every deployment refuses every caller but the owner (ADR-0007), with no off switch:
- `convex/auth.config.ts` trusts tokens through one custom JWT provider. Its issuer, key set and audience come from the deployment's environment: `AUTH_ISSUER`, `AUTH_JWKS` (a URL, or a `data:` URI) and `AUTH_AUDIENCE` (the MCP URL the token was made for). A push fails while one is missing.
- `convex/owner.ts` refuses with `NOT_OWNER` unless the token's subject is the deployment's `OWNER_ID`; with no `OWNER_ID` it refuses everyone. Build every public query and mutation with its `ownerQuery` and `ownerMutation`: lint refuses the plain builders, and `tests/owner.test.ts` calls every public function without the owner's identity.
- The MCP server forwards each signed-in request's `Authorization: Bearer` token to Convex.

## Who the MCP server lets in

`/mcp` is an OAuth protected resource for the owner alone (`src/mcp/sign-in.ts`, `src/mcp/endpoint.ts`). It reads the same four settings as Convex, from its own environment: `AUTH_ISSUER`, `AUTH_JWKS` (fetched, so a URL such as AuthKit's `https://<domain>/oauth2/jwks`, or a `data:` URI), `AUTH_AUDIENCE` (the exact public MCP URL, its `resource`) and `OWNER_ID`. A missing one stops the server at start-up (`src/instrumentation.ts`).
- `/.well-known/oauth-protected-resource/mcp` names the `resource` and the issuer as its authorization server.
- No token or a refused one (signature, issuer, audience, expiry, an agent-profile token, no `client_id` claim) gets 401 with `WWW-Authenticate: Bearer resource_metadata="<that URL>"`; another user gets 403; a key set that cannot be fetched gets 503.
- The transport is stateless: each `POST` gets a fresh server and no session id, and `GET` and `DELETE` get 405. The token's `client_id` (the Claude client) goes to the Todo tools in the request's auth info; each tool call is stored with it, and `find_activity` groups one client's calls into Traces when read.

Local deployments trust a signing key made once per machine, kept out of git in `~/.config/todo-app/local-signing-key.json`. `scripts/local-auth.ts` makes the key on first use, prints a local deployment's settings, and makes a token for the owner (subject `local-owner`, valid 30 days). The audience defaults to the dev server's `http://localhost:3100/mcp`, and the client id to `local-claude-code`.

To set up the owner's deployment (port 3210) and the dev server once, from the main checkout, with `npx convex dev` running:

```
node scripts/local-auth.ts env | npx convex env set --force
node scripts/local-auth.ts env >> .env.local
```

To let local Claude Code in, start it with a token: `.mcp.json` sends `TODO_APP_TOKEN` as the bearer token.

```
export TODO_APP_TOKEN=$(node scripts/local-auth.ts token)
```

The Scenario runner sets its own deployment and server and makes its own tokens; it needs no setup.

## No unique index

Convex has no unique index. Keep a key unique inside one mutation: query the index with `.unique()`, and insert only when nothing matches. Mutations are serializable, so two concurrent inserts conflict and one retries.

## Limits per query or mutation

- 1 s of user code (database calls do not count).
- 4 096 index ranges read: each `db.get` or `db.query` is one. Read many rows with one range, not one get per row.
- 32 000 documents scanned; 16 MiB read or written; 1 MiB per document.
- Queries read no clock: a subscribed query does not re-run when time passes. Pass the current instant and the zone as arguments (ADR-0005).
