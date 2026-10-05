# Phase 4: Safe re-import - Discussion Log

> Human audit trail only. Research/planning/execution use `04-CONTEXT.md`.

**Date:** 2026-10-04
**Areas completed:** What counts as changed; change/conflict alerts; missing sources.

| Question | Alternatives presented | User selection |
|---|---|---|
| Formatting-only HTML change | Content only; any source change; agent decides | Content only |
| Rename/move classification | Organisation change; content update; quiet | Organisation change |
| Retry/link repair classification | Local recovery; content update; quiet | Local recovery |
| Local edit with unchanged Moodle | Quiet unless Moodle changes; always flag; agent decides | Quiet unless Moodle changes |
| Refresh output | Summary + attention items; every item; counts only | Summary + attention items |
| Alert persistence | Until reviewed; conflicts only; latest report only | Until reviewed |
| Acknowledgement | Per item + bulk clean; per item only; bulk all | Per item + bulk clean |
| Conflict detail | Paths + reason; paths + text diff; item + status | Paths + text diff |
| Confirmed absence | First complete check; two complete checks; manual confirmation | First complete check |
| Incomplete refresh | Keep status + warning; unknown markers; abort reconciliation | Keep status + warning |
| Missing-item presentation | Normal list + badge; separate group; list + summary | Normal list + badge |
| Returning source | Clear missing + report; additional return review; agent decides | Clear missing + report |

## Planning handoff decision

The user invoked plan-phase before the final rename/section-move area was
discussed. The offered choices were **Use captured decisions** and **Finish
discussion first**. The user selected **Use captured decisions**, authorising
creation of CONTEXT.md from the twelve recorded answers and delegating a
non-destructive rename/move policy to research/planning under prior preservation
constraints. No additional rename/move preferences were invented.

## Deferred scope

Obsidian implementation remains a later integration scope. This phase remains
safe re-import. Product implementation, commits and branch changes are not part
of this context capture.
