#!/usr/bin/env node
// Parity gate for the TypeScript CLI: runs the harness suite (FPT_BIN must point at the CLI)
// and fails when a test outside ts-pending.json fails, or a listed test passes. The list may
// only shrink: delete entries as the matching commands are ported.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const harness = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pendingFile = path.join(harness, "ts-pending.json");
const pending = new Set(JSON.parse(fs.readFileSync(pendingFile, "utf8")));
if (pending.size === 0 && process.argv.includes("--require-pending")) throw new Error("ts-pending.json is empty");

const vitest = path.join(path.dirname(createRequire(path.join(harness, "package.json")).resolve("vitest/package.json")), "vitest.mjs");
const report = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fpt-parity-")), "report.json");
const run = spawnSync(process.execPath, [vitest, "run", "--reporter=json", `--outputFile=${report}`], {
	cwd: harness,
	env: process.env,
	stdio: ["ignore", "inherit", "inherit"],
});
if (!fs.existsSync(report)) {
	console.error(`parity: vitest produced no report (exit ${run.status})`);
	process.exit(2);
}

const results = JSON.parse(fs.readFileSync(report, "utf8"));
const outcome = new Map();
for (const file of results.testResults) {
	if (file.assertionResults.length === 0 && file.status === "failed") {
		console.error(`parity: ${file.name} failed to load: ${file.message}`);
		process.exit(2);
	}
	for (const test of file.assertionResults) outcome.set(test.fullName, test.status);
}

const unexpectedFailures = [];
const unexpectedPasses = [];
let passed = 0;
let expectedFailures = 0;
for (const [name, status] of outcome) {
	if (status === "passed") {
		passed++;
		if (pending.has(name)) unexpectedPasses.push(name);
	} else if (pending.has(name)) {
		expectedFailures++;
	} else {
		unexpectedFailures.push(`${name} (${status})`);
	}
}
const unknown = [...pending].filter((name) => !outcome.has(name));

console.log(`parity: ${passed} passed, ${expectedFailures} expected failures (ts-pending.json), ${outcome.size} total`);
const problems = [
	[unexpectedFailures, "failed but not listed in ts-pending.json"],
	[unexpectedPasses, "listed in ts-pending.json but passed: remove from the list"],
	[unknown, "listed in ts-pending.json but not found in the suite"],
];
let bad = false;
for (const [names, what] of problems) {
	if (names.length === 0) continue;
	bad = true;
	console.error(`parity: ${names.length} test(s) ${what}:`);
	for (const name of names) console.error(`  - ${name}`);
}
process.exit(bad ? 1 : 0);
