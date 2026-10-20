// Bundle entry: runs the CLI and leaves the exit code to the event loop (never process.exit,
// which could cut off stdout that has not drained yet).
import { run } from "./main";

process.exitCode = await run(process.argv.slice(2));
