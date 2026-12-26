# Scenarios

A Scenario runs real `claude -p` against the Todo tools, on a separate local Convex deployment (port 3412) and a separate `next dev` (port 3140). The owner's deployment (3210) and dev server (3100) stay untouched. The runner sets that deployment and that server to trust the local signing key and gives the runner and `claude -p` a token from it (`scripts/local-auth.ts`, see `docs/agents/convex.md`), so Scenarios go through the same sign-in and Convex owner check as production. Scenarios live in `scenario/scenarios/`.

```
pnpm scenarios [name-filter] [--repeat N]
```

## When to run them

The unit tests check what the tools return; only a Scenario checks what Claude does with them. Run the full set after a change to:
- the server instructions;
- a tool's description or input schema;
- the shape of a tool's answer.

Wording that reads well can still steer Claude wrong: a Recurrence line in the server instructions once made Claude ask instead of dropping a one-off Todo, and only a Scenario run showed it.

## A failure

Re-run the failing Scenario with `--repeat 3` and report the pass rate, such as "2 of 3". One pass after a failure is not a fix.

## Rules

- Run one Scenario run at a time: they share the ports.
- Each run costs real model calls; the runner prints the cost of each.
- Scenarios run on Opus by default. Set `SCENARIO_MODEL` (such as `sonnet`) to try another model.
- Real Convex enforces validators that a path untested under `convex-test` can break, so a Scenario that writes a changed shape is also the check for a schema change.
