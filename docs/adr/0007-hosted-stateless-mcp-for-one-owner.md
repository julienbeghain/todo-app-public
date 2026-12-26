# The MCP server is hosted, stateless, and open to one signed-in owner

The owner talks to Claude on the phone app, Claude desktop, claude.ai and Claude Code, and each must reach the same Todos with the owner's Mac off. So the MCP server runs on one always-on Fly.io machine in London, on a Convex cloud production deployment, at a fixed `fly.dev` URL. Claude's remote connectors sign in with OAuth, so the owner signs in through WorkOS AuthKit (ADR-0004), with sign-up off and one allowed user id. The server keeps no MCP sessions: each request stands alone and carries its token, so a deploy or restart breaks no client. We chose this over Vercel, which the first spec named, because a function host stops work at its time limit and keeps no memory between requests for pending logins; the same setup already runs the owner's other MCP server, where claude.ai and the phone app were checked end to end.

## Considered Options

- Vercel functions: no always-on process for pending logins, and work stops at the function's time limit.
- Stateful sessions stored in Convex: survives restarts, but adds code for a session Claude's connectors do not need.
- A self-hosted Convex backend on Fly: the owner would run its database and its upgrades.
- A shared secret between the server and Convex: a second lock to keep, which the later web UI could not use.
- One Trace per tool call: simpler, but a Retro could no longer see the calls of one conversation together.

## Consequences

- Single owner: any other signed-in user gets 403, and rows carry no owner id. A second user would mean an owner id on every table and in every query.
- Every Convex function checks that the caller's token belongs to the owner, through Convex's custom JWT provider. Whether Convex accepts a token whose audience is the MCP URL is checked before any other work depends on it.
- Without sessions, "one Trace covers one MCP session" (the first spec) no longer holds. Each tool call is stored with its Claude client (the token's OAuth client id) and its time, and a read groups one client's calls into a Trace when no gap between them exceeds 30 minutes. The `traces` table stops being keyed by MCP session id.
- `GET` and `DELETE /mcp` return 405. The localhost-only Host and Origin check is replaced by sign-in.
- The OAuth `resource` equals the URL typed into each client, so moving off `fly.dev` means adding the connector again on every client.
- Pending logins live in the machine's memory, so the app runs on one machine and deploys keep it at one.
- Local deployments stay for development (port 3210) and Scenarios (port 3412); the owner's real Todos live only in production.
- A merge to `main` deploys: CI, then `npx convex deploy` and `fly deploy`.
