---
phase: 03-moodle-import-and-oauth-access
plan: "07"
subsystem: real-session-proof
status: complete
tags: [moodle, chrome, protected-access]
---

# 03-07 — Actual IAL session proof

The student reported the login passing, then a fresh agent-run test captured the
actual protected-access evidence. The earlier timeout is retained in CHECKPOINT.md
as history and is superseded by this successful retry.

Command: `TMPDIR=/tmp/opencode cargo test --locked --test browser_session should_prove_real_ial_session -- --ignored --exact --nocapture`.

```text
course=verified
pdf_bytes=1370677 protected=true protection_warning=false
cleanup=complete
1 passed; 0 failed; elapsed 21.54 seconds
```

The selected IAL course was verified through the cookie-backed HTTP client. The
completed PDF has a real PDF signature; the anonymous control did not retrieve
accepted content. Owned browser profile and staging were removed by assertions.
No subject publication, raw cookie/account response or password recording occurred.

## Self-Check: PASSED

The actual session gate is cleared; plans 03-08 onward may proceed. Full LIVE-04
still requires the final genuine local import/reimport/selection gate in 03-13.
No commits were authorized.
