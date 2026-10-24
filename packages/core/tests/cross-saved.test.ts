// Cross test between the Rust and TS CLIs for saved imports (Phase 4 gate). Each case imports a fixture
// collection with one CLI, then re-imports (possibly after a change) with the other. The resulting tree must equal
// what the first CLI produces when it re-imports the same state itself (`last_local_update` aside, which is
// wall-clock time), so no artifact may compare differently, add versions or rewrite the manifest.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it, type TestContext } from "vitest";
import { collection, fixture, FixtureDir, REPO, snapshot } from "../../harness/src/index";

const RUST = path.join(REPO, "target/debug/fit-progress-tracker");
const TS = path.join(REPO, "packages/cli/bin/fit-progress-tracker");
const haveRust = fs.existsSync(RUST);
const CI = process.env.CI !== undefined && !["", "0", "false"].includes(process.env.CI);
const MISSING = `Rust binary missing at ${RUST} (run cargo build)`;

/** Without the Rust binary: a failing test under CI (nothing would be compared), a visibly skipped one locally. */
function suite(name: string, body: () => void): void {
	if (haveRust) {
		describe(name, body);
		return;
	}
	console.warn(`${name}: ${MISSING}`);
	describe(name, () => {
		it(`needs the Rust binary: ${MISSING}`, (ctx: TestContext) => {
			if (CI) throw new Error(`${name}: ${MISSING}; CI must compare against Rust, not skip`);
			ctx.skip();
		});
	});
}

function cli(bin: string, args: readonly string[]): any {
	const r = spawnSync(bin, ["--json", ...args], { encoding: "utf8", input: "" });
	const envelope = JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "null");
	if (r.status !== 0 || envelope?.ok !== true) throw new Error(`${path.basename(bin)} ${args.join(" ")}: ${r.stdout}${r.stderr}`);
	return envelope;
}
const importWith = (bin: string, input: FixtureDir, destination: string): any =>
	cli(bin, ["import-moodle", "--html", input.join("course.html"), "--destination", destination]);

/** The subject tree with the wall-clock `last_local_update` value masked. */
function tree(dir: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const [name, bytes] of snapshot(dir)) {
		const text = bytes.toString("latin1");
		out.set(name, name.endsWith(".toml") ? text.replace(/^last_local_update = "[^"]*"$/m, 'last_local_update = "<time>"') : text);
	}
	return out;
}
const copy = (from: string, to: string): void => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });

interface Case {
	name: string;
	input(): FixtureDir;
	/** Change applied after the first import, to the input collection and/or the subject folder. */
	change?(input: FixtureDir, subject: string): void;
}
const CASES: Case[] = [
	{ name: "ial", input: collection },
	{
		name: "ial-missing-pdf",
		input: () => {
			const dir = collection();
			fs.rmSync(dir.join("Přednášky/Prezentace k přednáškám/03_2026_Zasobnik_fronta.pdf"));
			return dir;
		},
	},
	{
		name: "ial-course-page-only",
		input: () => {
			const dir = new FixtureDir();
			dir.write("course.html", fixture("moodle/ial-course.html"));
			return dir;
		},
	},
	{
		name: "ial-changed-capture-and-edited-note",
		input: collection,
		change(input, subject) {
			input.write(
				"Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
				fixture("moodle/ial-assignment.html").replaceAll("nezasahujte", "neměňte"),
			);
			input.write("course.html", fixture("moodle/ial-course.html").replaceAll("Prezentace k přednáškám", "Prezentace přednášek"));
			fs.appendFileSync(path.join(subject, "IAL.md"), "\nMoje poznámka.\n");
		},
	},
];

/** `first` imports, then both CLIs re-import copies of that state; the `second` CLI's tree must equal `first`'s own. */
function crossCheck(first: string, second: string, c: Case): { subject: string; reimported: string } {
	const input = c.input();
	const work = new FixtureDir();
	const subject = work.join("2026-2027/winter/IAL-Algoritmy");
	importWith(first, input, subject);
	c.change?.(input, subject);
	const original = fs.readFileSync(path.join(subject, "IAL.toml"));
	const reference = work.join("reference");
	const reimported = work.join("reimported");
	copy(subject, reference);
	copy(subject, reimported);
	importWith(first, input, reference);
	importWith(second, input, reimported);
	expect(tree(reimported), `${c.name}: ${path.basename(second)} re-import differs from ${path.basename(first)}'s own`).toEqual(tree(reference));
	if (c.change === undefined) {
		// Nothing changed: every artifact compares Same, so no version, candidate or manifest byte moves.
		expect(fs.readFileSync(path.join(reimported, "IAL.toml")).equals(original), `${c.name}: manifest rewritten`).toBe(true);
		expect(tree(reimported)).toEqual(tree(subject));
	}
	return { subject: work.path, reimported };
}

suite("cross_saved", () => {
	for (const c of CASES) {
		it(`forward_rust_import_then_ts_reimport_${c.name}`, () => {
			crossCheck(RUST, TS, c);
		});
		it(`reverse_ts_import_then_rust_reimport_${c.name}`, () => {
			crossCheck(TS, RUST, c);
		});
	}

	it("reverse_rust_reads_and_rates_ts_written_manifest", () => {
		const input = collection();
		const root = new FixtureDir();
		importWith(TS, input, root.join("2026-2027/winter/IAL-Algoritmy"));
		const sem = ["--semester", "2026-2027/winter", "--subject", "IAL"];
		const listed = cli(RUST, ["--root", root.path, "list-items", ...sem]).result;
		expect(listed.items.length).toBe(4);
		const item = listed.items[0];
		const rated = cli(RUST, ["--root", root.path, "rate", ...sem, "--section", item.section, "--item", item.number, "--rating", "4"]).result;
		expect(rated.rating).toBe(4);
		// The Rust-edited manifest still re-imports unchanged with TS.
		const before = fs.readFileSync(root.join("2026-2027/winter/IAL-Algoritmy/IAL.toml"));
		importWith(TS, input, root.join("2026-2027/winter/IAL-Algoritmy"));
		expect(fs.readFileSync(root.join("2026-2027/winter/IAL-Algoritmy/IAL.toml")).equals(before)).toBe(true);
	});
});
