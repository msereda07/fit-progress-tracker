// Bundle entry: runs the CLI and leaves the exit code to the event loop (never process.exit before stdout
// drained, which could cut off output). `run` resolves only after stdout and stderr drained.
//
// The Node version is checked here, before `./main` (and with it undici) is loaded, so an older runtime, such as
// an old Electron, fails with a clear message instead of an import-time crash. The plugin's `--probe` relies on
// this: it prints a fixed line and exits 0 only on a supported runtime. Keep PROBE_OUTPUT equal to the plugin's.
export {};

const PROBE_OUTPUT = "fit-tracker-cli-probe-ok";
const EXIT_NODE_TOO_OLD = 78;
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);

if (major < 22 || (major === 22 && minor < 19)) {
	process.stderr.write(`fit-progress-tracker needs Node.js 22.19 or newer (found ${process.versions.node})\n`);
	process.exitCode = EXIT_NODE_TOO_OLD;
} else if (process.argv.length === 3 && process.argv[2] === "--probe") {
	process.stdout.write(`${PROBE_OUTPUT}\n`);
} else {
	const { isMainThread, workerData } = await import("node:worker_threads");
	if (!isMainThread && (workerData as { __fptCrawlWorker?: boolean } | null)?.__fptCrawlWorker === true) {
		const { runCrawlWorker } = await import("@fpt/core/src/import/crawl-worker");
		runCrawlWorker();
	} else {
		const { run } = await import("./main");
		process.exitCode = await run(process.argv.slice(2));
		// A cancelled import abandons its in-flight transfer (Rust drops the future); its socket must not keep the
		// process alive for up to the 30 minute transfer deadline. The unref'd timer fires only if something lingers.
		setTimeout(() => process.exit(), 1000).unref();
	}
}
