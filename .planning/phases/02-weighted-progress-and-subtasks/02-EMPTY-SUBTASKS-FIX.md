# Phase 02: Empty subtasks fix

- **Verifier gap:** A hand-edited `subtasks = []` loaded and refreshed as a leaf but `add-subtask` rejected it.
- **Fix:** Convert the empty array to an array of tables when adding its first child. Keep the parent's rating, inherit it on the child, and reset the parent's completed state. Retain unknown fields and comments; the empty array's inline comment moves to the first child's `[[items.subtasks]]` header because an array of tables has no value suffix.
- **Evidence:** Real CLI regression failed before the fix with `subtasks must be an array of tables`, then passed. `rustfmt --edition 2024 --check src/storage/manifest.rs tests/local_cli.rs` and `cargo test --all-targets` passed: 1 unit, 44 CLI, 10 manifest roundtrip tests. Existing unrelated compiler warnings remain.
- **Commit:** `da9a590` (`src/storage/manifest.rs`, `tests/local_cli.rs`). No other source files committed. Logic behavior still benefits from a human editor walkthrough.
