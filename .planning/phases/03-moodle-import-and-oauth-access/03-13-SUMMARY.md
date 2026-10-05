---
phase: 03-moodle-import-and-oauth-access
plan: "13"
status: complete
subsystem: actual-live-acceptance
---

# Actual live import acceptance

Automated real-deployment checks passed with student SSO participation. The user
explicitly closed Phase 3 on 2026-10-04, signing off the remaining human checkpoint.

## Real commands and results

`TMPDIR=/tmp/opencode cargo test --locked --test browser_session should_import_and_reimport_real_ial -- --ignored --exact --nocapture`:

```text
three fresh CLI/browser imports completed
manual state/comments/annotations retained
deleted PDF restored; local targets valid
1 passed in 114.41 seconds
```

Retained subject: `/tmp/opencode/fpt-moodle-376914-0/IAL-subject`.

`TMPDIR=/tmp/opencode cargo test --locked --test browser_session should_select_real_ial_into_active_local_semester -- --ignored --exact --nocapture`:

```text
one IAL course selected through actual CLI prompts
source winter / local summer mismatch preserved
no preference write; local targets valid
1 passed in 42.73 seconds
```

Retained selection subject:
`/tmp/opencode/fpt-moodle-382408-0/2026-2027/summer/IAL-Algoritmy`.
The harness selected the observed winter source term and IAL card, into its owned
local summer semester. No original subject was a destination.

Earlier actual session proof 03-07 verified the course and 1370677-byte protected
PDF with anonymous denial and cleanup. Final CLI successes independently require
successfully published trusted protected material, zero file/page failures and no
expiry/budget truncation. Auth state is not a subject artifact.

## Human sign-off

The user's explicit “phase 3 closed” resolves the final checkpoint. The annotation
in the first retained subject was deliberately added by acceptance. Subsequent
Obsidian integration is a new design scope, not a change to this closed plan.

All production changes remain uncommitted; no commit was authorized.

## Self-Check: PASSED; HUMAN CHECKPOINT SIGNED OFF
