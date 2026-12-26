# Deterministic first, inference fills the gaps

The app handles everything a rule or a published dataset can express, and the Agent's judgement covers only what is left; the tools let the Agent act on its judgement rather than encode every case in advance. This refines ADR-0001: the Agent turns the owner's words into precise data (a full RRULE Schedule, a region's public holidays), the app's code works out the results, and the Agent fills the gaps (it judges when a Skip condition such as "skip when travelling" holds, or moves an antibiotics course's end date after a Dropped dose). We chose this over modelling every edge case in the app, which removes the flexibility the Agent exists to provide, and over leaving dates and rules to the Agent, which makes arithmetic depend on a model and fails when no chat is open.

## Consequences

- When the app can find candidates deterministically, it does, and the Agent only judges them: a Recurrence's Skip condition is its own field so that "every Recurrence with a Skip condition" is a query, not a text search.
- New cases are handled first by asking whether the tools let the Agent act, not by adding a rule for them.
