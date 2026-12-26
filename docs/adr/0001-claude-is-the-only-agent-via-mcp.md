# Claude is the only Agent, reached through an MCP connector

The owner runs the app on a Claude subscription and will not pay for model API calls, so the app has no chat of its own and calls no model. Claude (claude.ai, the mobile app, Claude Code) is the Agent: it reaches the app through the app's MCP server, and does all judgement there. The app only stores data and executes deterministic work, such as creating Recurrence Occurrences.

## Consequences

- Nothing that needs judgement happens unless the owner talks to Claude or a Claude scheduled task runs; Recommendations exist so that work without the owner present can wait for a decision.
- Gmail and Google Calendar are reached through Claude's own connectors, not by the app.
- The MCP server sees tool calls, not the conversation, so every write tool takes a Reason.
