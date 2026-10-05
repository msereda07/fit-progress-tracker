# 03-07 — Actual browser-session checkpoint

Date: 2026-10-04
Status: **Resolved by successful fresh retry; see 03-07-SUMMARY.md**

## Attempt

```sh
TMPDIR=/tmp/opencode cargo test --locked --test browser_session \
  should_prove_real_ial_session -- --ignored --exact --nocapture
```

The owned Chrome process and CDP connection started, and the test waited for the
selected Moodle course-ready predicate. It returned:

```text
browser: login-timeout
1 test failed after 602.31 seconds
```

No protected course HTTP fetch or PDF transfer was reached. Browser launch/CDP
connectivity is not protected access proof. The result does not establish whether
the student completed SSO, saw a different Moodle page, or encountered another
browser-side barrier. Do not infer a failed password or change session/DOM checks
without that evidence.

The failure path ran owned-browser cleanup; no `fpt-session-*` profile remains in
the inspected `/tmp/opencode` parent. Chrome also created an auxiliary
`com.google.Chrome.*` temporary directory; it was not read for secret values or
removed blindly. No subject files, raw HTML, cookies or credentials were saved.

## Resume question

Did the dedicated Chrome window open, and did the student complete VUT SSO/MFA?
If login completed, identify only the resulting page type (IAL course, Moodle
course list, SSO page or error); no password, token, cookie or account screenshot is
required. Retry the actual gate with the student available, or investigate the
reported browser/readiness boundary first.

This describes the first failed attempt. The later successful retry is recorded
in `03-07-SUMMARY.md` and clears the early gate. Full LIVE-04/Phase 3 acceptance
still requires actual local import/reimport in 03-13.
