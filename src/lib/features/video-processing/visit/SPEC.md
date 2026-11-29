# Visit

A presence at one location, built from entry and exit events of one processing job.

## Status

- `open`: an entry has no exit yet. `exitTimestamp` and `durationSeconds` are null.
- `closed`: exactly one open visit matched the exit. Duration is `exitTimestamp - entryTimestamp` in seconds.
- `needs_review`: more than one open visit could match the exit. None of them is closed.
- `incomplete`: an exit has no single matching entry. `entryTimestamp` and `durationSeconds` are null.

## Rules

- `personId` stays null when both events are anonymous.
- A missing exit time is never filled in.
- An exit farther than `maxVisitSeconds` after the entry does not close it.
- Active visits are those whose processing job is `active`. Reprocessing writes another job and leaves the active visit in place until activation changes.
