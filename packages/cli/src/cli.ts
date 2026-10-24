// Bundle entry: runs the CLI and leaves the exit code to the event loop (never process.exit before stdout
// drained, which could cut off output). `run` resolves only after stdout and stderr drained.
import { run } from "./main";

process.exitCode = await run(process.argv.slice(2));
// A cancelled import abandons its in-flight transfer (Rust drops the future); its socket must not keep the
// process alive for up to the 30 minute transfer deadline. The unref'd timer fires only if something lingers.
setTimeout(() => process.exit(), 1000).unref();
