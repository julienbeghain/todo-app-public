# A todo app with no app

You ask Claude, on any device, and it saves, finds and changes your todos. There is no screen to open: the app is an MCP server with a database behind it, and Claude is the only interface.

- **Nothing is saved silently.** Claude saves a todo when you ask, or offers to and waits for a yes.
- **Repeating todos follow real life.** One can come back on fixed dates, or count from the last time you did it. It can leave out public holidays, and it can hold a condition such as "skip when travelling".
- **Times know where you are.** A deadline set in London is one moment everywhere. A habit at 8 in the morning stays at 8 in the morning when you travel.
- **Every change has a reason.** Each write is kept in a history with why it was made.

It is live, and it has one owner, me: the live server refuses everyone else.

## How it works

```
Claude (phone, desktop, web, Claude Code)
  → MCP server      Next.js on Fly.io, sign-in through WorkOS AuthKit
  → Todo tools      src/todo-tools: what Claude can call, and what the words mean
  → Convex          convex/: todos, repeating schedules, history
```

The code does what a rule can express, such as working out dates. Claude does what needs judgement, such as deciding whether you are travelling. [ADR-0006](docs/adr/0006-deterministic-first-inference-fills-the-gaps.md) gives the reasoning.

## Where to look

| | |
| --- | --- |
| [`docs/adr/`](docs/adr) | The seven decisions that shaped it, with what was turned down |
| [`GLOSSARY.md`](GLOSSARY.md) | The words the code, the tools and Claude all share, including some for parts not built yet |
| [`src/todo-tools/`](src/todo-tools) | The tools and the instructions Claude reads |
| [`convex/recurrence.ts`](convex/recurrence.ts) | How repeating dates are worked out |
| [`scenario/`](scenario) | Tests that send a real request to a real Claude, then check what it saved |

## Run the checks

```
pnpm install
pnpm lint
pnpm typecheck
pnpm test
```

To run the app itself, see [`docs/agents/convex.md`](docs/agents/convex.md).

## About this copy

This is a snapshot of a private repo, taken in December 2026. The code is the same; some example data in the tests was changed, and the commit history and tickets are not included.

## Licence

[MIT](LICENSE).
