#!/usr/bin/env node
// Port of tests/support/fake_browser.rs: stands in for Chrome. With FPT_FAKE_EXIT it exits at
// once; otherwise it checks the launch-flag contract, publishes DevToolsActivePort and idles.
// A failed check exits 101 like a Rust panic.

import * as fs from "node:fs";
import * as path from "node:path";

function check(condition, message) {
	if (!condition) {
		process.stderr.write(`fake-browser: assertion failed: ${message}\n`);
		process.exit(101);
	}
}

if (process.env.FPT_FAKE_EXIT !== undefined) {
	process.exit(0);
}

const args = process.argv.slice(2);
check(args.includes("--remote-debugging-address=127.0.0.1"), "--remote-debugging-address=127.0.0.1");
check(args.includes("--remote-debugging-port=0"), "--remote-debugging-port=0");
check(
	!args.some((a) => a === "--no-sandbox" || a.startsWith("--remote-allow-origins")),
	"no --no-sandbox / --remote-allow-origins",
);
const prefix = "--user-data-dir=";
const profileArg = args.find((a) => a.startsWith(prefix));
check(profileArg !== undefined, "--user-data-dir");
const profile = profileArg.slice(prefix.length);
check(process.env.TMPDIR === profile, "TMPDIR equals the profile directory");
const port = process.env.FPT_FAKE_PORT;
check(port !== undefined, "FPT_FAKE_PORT");
fs.writeFileSync(path.join(profile, "DevToolsActivePort"), `${port}\n/devtools/browser/fixture\n`);
setInterval(() => {}, 100);
