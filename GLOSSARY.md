# todo-app

An orchestrator of the owner's life and work, single-user for now, driven by natural language. Claude does the orchestrating; Todos and Memory live in the app, appointments stay in the owner's calendar, and the web UI is where the owner views and adjusts the result.

## Language

**Todo**:
One thing to be done, with a title, optional notes, a Status, an optional due date and an optional Source.
_Avoid_: Task, item, action

**Status**:
Where a Todo stands: open, done or dropped.

**Done**:
The Status of a Todo that was finished.
_Avoid_: Completed, closed, checked

**Dropped**:
The Status of a Todo the owner or Agent decided not to do; it stays in history, unlike a deleted Todo.
_Avoid_: Cancelled, archived, abandoned

**Recommendation**:
An action outside the app that the Agent proposes, such as a calendar event, kept with its Reason and Source until the owner accepts or rejects it.
_Avoid_: Suggestion, proposal, draft

**Expired**:
The state of a pending Recommendation whose date passed before the owner decided.
_Avoid_: Stale, lapsed, cancelled

**Zoned time**:
A Todo's time stored with the time zone it is anchored to, such as a deadline set by someone in London.
_Avoid_: Fixed time, absolute time, UTC time

**Floating time**:
A Todo's time that keeps its local hour wherever the owner is, used for body-clock habits such as tablets or bedtime.
_Avoid_: Local time, relative time

**Recurrence**:
A Todo that comes back: it makes a series of Occurrences by its Schedule, and outlives each of them. Its Schedule can change from a date onward; earlier dates keep the Schedule they had.
_Avoid_: Repeat, routine, template

**Schedule**:
The parameters of a Recurrence: how often it comes back (daily, weekly, monthly or yearly), on which days, whether it counts from fixed dates or from when the last Occurrence was Done, which dates it leaves out (set dates, calendar patterns, or the public holidays of a region), and whether it ends after a number of Occurrences, at an end date, or never.
_Avoid_: Rule, pattern, scheduled task (a timed Claude run)

**Occurrence**:
One date a Recurrence's Schedule gives, shown like a Todo; it is kept on its own only once it is changed, and dropping it skips that date only.
_Avoid_: Instance, copy, repeat

**Skip condition**:
A fact about the owner's life, written on a Recurrence, under which its Occurrences are dropped, such as "skip when travelling"; the Agent judges when it holds.
_Avoid_: Exception, rule, filter

**Missed**:
The state of a past Occurrence that was neither Done nor Dropped once its Recurrence's next date came; it is no longer overdue, but stays visible when asked for.
_Avoid_: Skipped, lapsed, overdue

**Label**:
A free-form tag on a Todo that the Agent creates and applies at its own judgement; "Life" and "Work" are Labels like any other.
_Avoid_: Area, category, project, list

**Agent**:
Claude acting on the owner's Todos through the app's tools.
_Avoid_: Assistant, bot, AI

**Briefing**:
"Here's what to do today": the Agent's on-demand summary of today's Todos, appointments and pending Recommendations, in the owner's time zone at that moment.
_Avoid_: Digest, daily summary, agenda

## Memory

**Memory**:
What the Agent knows about the owner, kept in the app so every Claude surface shares it: Observations plus Pages.
_Avoid_: Guide, notes, preferences, context

**Observation**:
One dated thing the Agent noticed about the owner, with the Source it came from; Observations are only ever added, never rewritten.
_Avoid_: Fact, memory item, note, inbox entry, raw

**Superseded**:
The state of an Observation that a newer Observation replaced; it stays in the history, linked to its replacement.
_Avoid_: Outdated, obsolete, deleted, overwritten

**Stale**:
The state of a Page that still cites a Superseded Observation and needs to be compiled again.
_Avoid_: Outdated, dirty, expired

**Source**:
Where an Observation or a Todo came from, such as a chat or an email.
_Avoid_: Origin, reference

**Page**:
The Agent's organised understanding of one topic it chose, citing the Observations it was compiled from.
_Avoid_: Note, article, wiki page, file

**Compile**:
The Agent folding new Observations into Pages.
_Avoid_: Consolidate, sync, digest

## Improvement

**Trace**:
The record of the tool calls one Claude client made with no gap over 30 minutes between them, with their inputs, results and times; worked out when read, from calls stored one by one.
_Avoid_: Log, session log, transcript

**Activity**:
The history of every change to a Todo, Observation or Page: who made it (Agent or owner), the value before and after, and the Trace that caused it.
_Avoid_: Log, audit log, events

**Reason**:
The Agent's short statement of why it made a change, kept with the change.
_Avoid_: Justification, comment, note

**Correction**:
A change the owner makes to something the Agent did.
_Avoid_: Fix, override, edit

**Scenario**:
A repeatable check of the Agent: a starting state, a request in plain words, and the end state the app must reach.
_Avoid_: Test case, eval, fixture

**Retro**:
A review of Traces and Activity, mostly Corrections, that turns what went wrong into lessons for the Agent or the app.
_Avoid_: Review, reflection, post-mortem
