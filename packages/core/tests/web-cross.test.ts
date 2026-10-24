// Cross test between the Rust and TS CLIs for web imports (Phase 5b gate). A node:http fixture site is served
// on a public address inside a private network namespace (see web-cross-runner.mjs), because both CLIs refuse
// loopback hosts. Each case builds a subject with one CLI, changes the site (and local files), then re-imports
// copies with both CLIs: the other CLI's tree must equal the first CLI's own (`last_local_update` masked). The
// fresh cases compare the two CLIs' first imports directly.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { FixtureDir, REPO, snapshot } from "../../harness/src/index";

const RUST = path.join(REPO, "target/debug/fit-progress-tracker");
const TS = path.join(REPO, "packages/cli/bin/fit-progress-tracker");
const RUNNER = path.join(REPO, "packages/core/tests/web-cross-runner.mjs");
const HOST = "8.8.8.8";
const PORT = 8080;
const ORIGIN = `http://${HOST}:${PORT}`;
const SEMESTER = "2026-2027/winter";

const haveRust = fs.existsSync(RUST);
const haveNetns = spawnSync("unshare", ["-rn", "ip", "link", "set", "lo", "up"]).status === 0;
if (!haveRust) console.warn(`web-cross: skipped, Rust binary missing at ${RUST} (run cargo build)`);
if (!haveNetns) console.warn("web-cross: skipped, unprivileged network namespaces (unshare -rn) unavailable");

const HTML = { "Content-Type": "text/html; charset=UTF-8" };
const PDF = { "Content-Type": "application/pdf" };
function site(variant: string): Record<string, { status?: number; headers: Record<string, string>; body?: string }> {
	return {
		"/study/course/IAL/public/": {
			headers: HTML,
			body:
				"<html><head><title>Course site</title></head><body><div id='head'><h1>Formal Languages</h1></div>" +
				"<ul><li><a href='other.php'>Other</a></li></ul>" +
				`<div id='content'><h2>Lectures</h2><p>${variant}</p><ul>` +
				"<li><a href='../files/l1.pdf'>Lecture 1</a></li><li><a href='../private/secret.pdf'>Private</a></li>" +
				"<li><a href='https://example.org/book'>Book</a></li></ul></div></body></html>",
		},
		"/study/course/IAL/public/other.php": {
			headers: HTML,
			body:
				"<html><head><title>Course site</title></head><body><div id='content'><h2>Other</h2>" +
				`<p>${variant} <a href='deeper.php'>Deeper</a> <a href='/elsewhere/notes.pdf'>Notes</a></p></div></body></html>`,
		},
		"/study/course/IAL/public/deeper.php": {
			headers: HTML,
			body: `<html><head><title>Course site</title></head><body><div id='content'><h2>Deeper</h2><p>${variant} <a href='../files/extra.pdf'>Extra</a></p></div></body></html>`,
		},
		"/study/course/IAL/files/l1.pdf": { headers: PDF, body: `%PDF-1.4\nl1 ${variant}` },
		"/study/course/IAL/files/extra.pdf": { headers: PDF, body: `%PDF-1.4\nextra ${variant}` },
		"/elsewhere/notes.pdf": { headers: PDF, body: "%PDF-1.4\nnotes" },
		"/study/course/IAL/private/secret.pdf": { status: 302, headers: { Location: `${ORIGIN}/login/?referer=x` } },
	};
}

type Step = { name?: string; bin?: string; args?: string[]; site?: string; copy?: [string, string]; write?: [string, string] };
const subjectOf = (root: string): string => path.join(root, SEMESTER, "IAL-Algoritmy");
const webImport = (bin: string, root: string, first: boolean): Step => ({
	name: `${path.basename(path.dirname(path.dirname(bin)))} import-web`,
	bin,
	args: ["import-web", ...(first ? ["--url", `${ORIGIN}/study/course/IAL/public/`, "--code", "IAL"] : []), "--destination", subjectOf(root)],
});

interface Case {
	name: string;
	/** Builds the subject in `root` with `bin`. */
	build(bin: string, root: string): Step[];
	/** Changes applied to the built subject before both re-imports. */
	change(root: string): Step[];
	/** A file the re-import must have produced, so the comparison covers the interesting path. */
	marker: string;
}
const CASES: Case[] = [
	{
		name: "site-refresh-with-edited-note",
		build: (bin, root) => [webImport(bin, root, true)],
		change: (root) => [{ site: "second" }, { write: [path.join(subjectOf(root), "web/Course site/public/index.md"), "my notes\n"] }],
		// Upstream changed under a locally edited note: a new version beside it.
		marker: "web/Course site/public/index-2.md",
	},
	{
		name: "picked-links-refreshed-by-web-import",
		build: (bin, root) => [
			webImport(bin, root, true),
			{
				name: "import-links",
				bin,
				args: ["--root", root, "import-links", "--semester", SEMESTER, "--subject", "IAL", "--urls", `${ORIGIN}/study/course/IAL/public/deeper.php ${ORIGIN}/elsewhere/notes.pdf`],
			},
		],
		change: () => [{ site: "second" }],
		marker: "web/Course site/public/Deeper/index.md",
	},
];

function runPlan(steps: Step[]): { step: string; status: number; stdout: string; stderr: string }[] {
	const dir = new FixtureDir();
	const plan = dir.join("plan.json");
	fs.writeFileSync(plan, JSON.stringify({ host: HOST, port: PORT, sites: { first: site("first"), second: site("second") }, steps: [{ site: "first" }, ...steps] }));
	const r = spawnSync("unshare", ["-rn", process.execPath, RUNNER, plan], { encoding: "utf8", timeout: 120_000 });
	if (r.status !== 0) throw new Error(`runner failed (${r.status}): ${r.stderr}`);
	const results = JSON.parse(r.stdout);
	for (const result of results) {
		const envelope = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "null");
		if (result.status !== 0 || envelope?.ok !== true) throw new Error(`${result.step}: ${result.stdout}${result.stderr}`);
	}
	return results;
}

/** The subject tree with the wall-clock `last_local_update` value masked. */
function tree(dir: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const [name, bytes] of snapshot(dir)) {
		const text = bytes.toString("latin1");
		out.set(name, name.endsWith(".toml") ? text.replace(/^last_local_update = "[^"]*"$/m, 'last_local_update = "<time>"') : text);
	}
	return out;
}

/** `first` builds and changes the subject; both CLIs re-import copies; the `second` CLI's tree must equal `first`'s. */
function crossCheck(first: string, second: string, c: Case): void {
	const work = new FixtureDir();
	const [built, own, other] = ["built", "own", "other"].map((n) => work.join(n)) as [string, string, string];
	runPlan([
		...c.build(first, built),
		...c.change(built),
		{ copy: [built, own] },
		{ copy: [built, other] },
		webImport(first, own, false),
		webImport(second, other, false),
		// The first CLI still reads and edits what the second one wrote.
		{ name: "list-items", bin: first, args: ["--root", other, "list-items", "--semester", SEMESTER, "--subject", "IAL"] },
	]);
	const expected = tree(subjectOf(own));
	expect([...expected.keys()]).toContain(c.marker);
	expect(tree(subjectOf(other))).toEqual(expected);
}

describe.skipIf(!haveRust || !haveNetns)("cross_web", () => {
	for (const c of CASES) {
		it(`fresh_import_rust_equals_ts_${c.name}`, () => {
			const work = new FixtureDir();
			const [rust, ts] = [work.join("rust"), work.join("ts")];
			runPlan([...c.build(RUST, rust), ...c.build(TS, ts)]);
			const expected = tree(subjectOf(rust));
			expect(expected.size).toBeGreaterThan(3);
			expect(tree(subjectOf(ts))).toEqual(expected);
		});
		it(`forward_rust_import_then_ts_reimport_${c.name}`, () => crossCheck(RUST, TS, c));
		it(`reverse_ts_import_then_rust_reimport_${c.name}`, () => crossCheck(TS, RUST, c));
	}
});
