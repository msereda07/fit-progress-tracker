rust-golden - dev-only golden generator for the TypeScript port
================================================================

Records the behaviour of the Rust crate (public API only: import::markdown, import::moodle,
import::refresh, plus tests/support/semantic_probe.rs) into tests/goldens/. It is NOT part of the
root package (empty [workspace] table in its Cargo.toml). Keep the build output out of the repo:

  Regenerate:
    CARGO_TARGET_DIR=/tmp/fpt-golden-target cargo run --manifest-path tools/rust-golden/Cargo.toml --release

  Verify determinism / drift (regenerates into a temp dir, diffs against tests/goldens/, exit 1 on any
  difference; tests/goldens/corpus is input and is not compared):
    CARGO_TARGET_DIR=/tmp/fpt-golden-target cargo run --manifest-path tools/rust-golden/Cargo.toml --release -- --check

Corpus (input, committed): tests/goldens/corpus/*.html + index.json (provenance) + pairs.json.
Re-extract only when the Rust test sources change:
    node tools/rust-golden/extract-corpus.mjs

Layout of the output: see tests/goldens/LAYOUT.txt. Markdown goldens use the extension .mkgold:
.gitignore ignores *.md*, which also matches .mdgold and any name containing ".md".

Not reachable through the public API (listed in tests/goldens/urls/unreachable.json):
  moodle::clean_url / url_key / endpoint_id (pub(crate), observed through readers only),
  markdown::decode, refresh::bound_history / HistoricalProof construction.
