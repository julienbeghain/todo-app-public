# Occurrences are worked out from the Schedule, not stored ahead

A Recurrence's Occurrences are calculated from its Schedule whenever they are read, and an Occurrence is stored only once it changes (Done, Dropped, a note, a moved time), keyed by its Recurrence and its original date. The Schedule already defines every date, so a stored copy would drift when the Schedule is edited, and it would need a timer to make the next one, which runs code with no Agent or owner behind it. Most todo apps instead keep one "next" item and move it forward on completion; calendar systems (iCalendar, Google Calendar, Apple EventKit) work out dates on read and store only exceptions, and we follow them.

## Considered Options

- Store the next Occurrence and make the one after when its date arrives or it is Done: needs a nightly job per owner, and edits to the Schedule leave stored copies out of date.
- Store every Occurrence in a window (such as 14 days): a daily Recurrence fills the list with open Todos.

## Consequences

- Convex does not re-run a subscribed query when time passes, so every read takes today's date and zone as arguments (as ADR-0003 already requires for the zone); the UI moves the date on at midnight.
- A read with no date range shows each Recurrence's next Occurrence and its overdue one only; Missed and far-future dates need a range.
- Missed is a calculation, not history: a library or holiday-data change can move a past Missed date with no Activity entry. Done and Dropped are stored, so what the owner did is kept. Pin the date library's version.
- Tools take two kinds of id: a Todo id and an Occurrence id made from the Recurrence and the date. One function stores an Occurrence on its first change, with one record per Recurrence and date.
- Because the id holds the original date, a Schedule counted from the last Done cannot open its next Occurrence on a date already settled. A Done one whole interval early, such as the 14 March Occurrence Done on 7 March with "every 7 days", skips 14 March and opens 21 March. Accepted: it needs a Done a full interval early.
- Reversible at moderate cost: storing the next N dates would not change the data model.
