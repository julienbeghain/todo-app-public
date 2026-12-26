# Memory is append-only Observations compiled into Pages

The Agent keeps what it learns about the owner as Observations, which are only ever added, each with its Source, and which a newer Observation can supersede; it organises them into Pages that cite the Observations they came from. We chose this over a single editable notes document so that every belief traces back to where it came from: the Agent reads email, so a crafted message could plant a false preference, and supersession removes stale facts from what the Agent believes without erasing their history.

## Considered Options

- One free-text document the Agent rewrites: simplest, but no provenance, and every edit rewrites everything.
- A hosted memory service (Mem0, Zep, Letta): runs its own model calls, which ADR-0001 rules out, and takes judgement away from the Agent.
