// Cross-CLI scenarios for saved Moodle imports (Phase 4 review). Each scenario is checked two ways:
//  (a) a FRESH import of the same input by the Rust and by the TS CLI gives byte-identical trees (only the wall-clock
//      `last_local_update` masked), parsed-equal `--json` envelopes and parsed-equal `--json --events` streams;
//  (b) a Rust import followed by a TS re-import, and a TS import followed by a Rust re-import, give the same tree
//      (and envelope) as the first CLI re-importing the same state itself.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it, type TestContext } from "vitest";
import { byteOrder, collection, fixture, FixtureDir, REPO } from "../../harness/src/index";

const RUST = path.join(REPO, "target/debug/fit-progress-tracker");
const TS = path.join(REPO, "packages/cli/bin/fit-progress-tracker");
const haveRust = fs.existsSync(RUST);
const CI = process.env.CI !== undefined && !["", "0", "false"].includes(process.env.CI);
const MISSING = `Rust binary missing at ${RUST} (run cargo build)`;
const TIMEOUT = 120_000;

/** Without the Rust binary: a failing test under CI, a visibly skipped one locally. */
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

interface Run {
	status: number | null;
	stderr: string;
	/** Every stdout line, parsed, with `normalize` applied before parsing. */
	lines: any[];
}

/** Runs a CLI with stdin held open until it exits (`--events` treats stdin EOF as cancel). */
function run(bin: string, args: readonly string[], normalize: (text: string) => string): Promise<Run> {
	return new Promise((resolve, reject) => {
		const child = spawn(bin, args, { stdio: "pipe" });
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		child.stdin.on("error", () => {});
		child.stdout.on("data", (b: Buffer) => out.push(b));
		child.stderr.on("data", (b: Buffer) => err.push(b));
		child.once("error", reject);
		child.once("close", (status) => {
			const stdout = normalize(Buffer.concat(out).toString("utf8"));
			try {
				const lines = stdout
					.split("\n")
					.filter((line) => line !== "")
					.map((line) => JSON.parse(line));
				resolve({ status, stderr: normalize(Buffer.concat(err).toString("utf8")), lines });
			} catch (error) {
				reject(new Error(`${path.basename(bin)} ${args.join(" ")}: ${error}\n${stdout}`));
			}
		});
	});
}

const importArgs = (input: FixtureDir, destination: string, events: boolean): string[] => [
	"--json",
	...(events ? ["--events"] : []),
	"import-moodle",
	"--html",
	input.join("course.html"),
	"--destination",
	destination,
];

/** Replaces each real path (longest first) with a stable token so outputs of different work dirs compare. */
const normalizer =
	(...subs: [string, string][]) =>
	(text: string): string =>
		subs.reduce((acc, [from, to]) => acc.split(from).join(to), text);

/** Every file (and symlink target) under `dir` in byte order; `last_local_update` in manifests is masked. */
function tree(dir: string, work: string): Record<string, string> {
	const found: [string, string][] = [];
	const walk = (current: string): void => {
		for (const name of fs.readdirSync(current)) {
			const full = path.join(current, name);
			const rel = path.relative(dir, full);
			const meta = fs.lstatSync(full);
			if (meta.isSymbolicLink()) found.push([rel, `-> ${fs.readlinkSync(full).split(work).join("<W>")}`]);
			else if (meta.isDirectory()) walk(full);
			else if (meta.isFile()) {
				const text = fs.readFileSync(full).toString("latin1");
				found.push([rel, name.endsWith(".toml") ? text.replace(/^last_local_update = "[^"]*"$/m, 'last_local_update = "<time>"') : text]);
			}
		}
	};
	if (fs.existsSync(dir)) walk(dir);
	found.sort(([a], [b]) => byteOrder(a, b));
	return Object.fromEntries(found);
}
const copy = (from: string, to: string): void => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });

const BASE = "Přednášky/Prezentace k přednáškám";
const PDF1 = "01_2026_Uvod_a_slozitost.pdf";
const PDF2 = "02_2026_ADT_seznamy.pdf";
const PDF3 = "03_2026_Zasobnik_fronta.pdf";

interface Scenario {
	name: string;
	/** Before any import: the destination (no manifest yet) already holds these. */
	pre?(subject: string, work: string): void;
	/** Upstream change: applied to the input after the first import (b), before the only import (a). */
	mutateInput?(input: FixtureDir): void;
	/** User edits of the subject after the first import (b); also done before the fresh import (a) when `editAlsoFresh`. */
	edit?(subject: string, work: string): void;
	editAlsoFresh?: boolean;
	/** The import is refused by both CLIs. */
	refused?: boolean;
}

const editFile = (file: string, change: (text: string) => string): void => {
	fs.writeFileSync(file, change(fs.readFileSync(file, "utf8")));
};

const SCENARIOS: Scenario[] = [
	{
		name: "hand-edited-manifest-with-comments-and-section-rename",
		mutateInput: (input) => {
			input.write("course.html", fixture("moodle/ial-course.html").replaceAll("Organizace zkoušek", "Organizace zkoušek 2026"));
		},
		edit: (subject) => {
			editFile(path.join(subject, "IAL.toml"), (text) =>
				`# můj komentář ěščř\n${text
					.replace('code = "IAL"', 'code = "IAL" # předmět')
					.replace("done = false\n", "done = false # nechat\n")}\n# závěrečná poznámka ěščř\n`,
			);
		},
	},
	{
		name: "activity-moved-between-sections",
		mutateInput: (input) => {
			fs.renameSync(input.join("Domácí úlohy/Zadání_1_domácí_úlohy"), input.join("Přednášky/Zadání_1_domácí_úlohy"));
		},
	},
	{
		name: "duplicate-pdf-copy",
		mutateInput: (input) => {
			fs.copyFileSync(input.join(BASE, PDF1), input.join(BASE, "01_copy.pdf"));
		},
	},
	{
		name: "hand-created-files-at-collision-paths",
		mutateInput: (input) => {
			input.write(`${BASE}/${PDF1}`, "%PDF-1.4\nchanged upstream\n");
		},
		edit: (subject) => {
			const dir = path.join(subject, BASE);
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(path.join(dir, "mine.txt"), "mine\n");
			fs.writeFileSync(path.join(dir, ".fit-upstream-artifact-1-2.bin"), "hand-made baseline\n");
			fs.writeFileSync(path.join(dir, "01_2026_Uvod_a_slozitost-2.pdf"), "hand-made copy\n");
		},
		editAlsoFresh: true,
	},
	{
		name: "progress-kept-while-upstream-pdfs-removed",
		mutateInput: (input) => {
			fs.rmSync(input.join(BASE, PDF1));
			fs.rmSync(input.join(BASE, PDF2));
		},
		edit: (subject) => {
			editFile(path.join(subject, "IAL.toml"), (text) =>
				text
					.replace("done = false\n", "done = true\nrating = 4\n")
					.replace("done = false\n", "done = true\nrating = 4\n"),
			);
		},
	},
	{
		name: "symlinked-ial-md-refused",
		pre: (subject, work) => {
			fs.mkdirSync(subject, { recursive: true });
			fs.symlinkSync(path.join(work, "outside.md"), path.join(subject, "IAL.md"));
		},
		refused: true,
	},
	{
		name: "pre-existing-hand-written-files-without-manifest",
		pre: (subject) => {
			fs.mkdirSync(path.join(subject, BASE), { recursive: true });
			fs.writeFileSync(path.join(subject, "IAL.md"), "# moje IAL\n");
			fs.writeFileSync(path.join(subject, BASE, PDF1), "hand-written pdf\n");
		},
	},
	{
		name: "edited-notes-and-upstream-change-with-reviews",
		mutateInput: (input) => {
			input.write(
				"Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
				fixture("moodle/ial-assignment.html").replaceAll("nezasahujte", "neměňte"),
			);
		},
		edit: (subject) => {
			fs.appendFileSync(path.join(subject, "IAL.md"), "\nMoje poznámka.\n");
			fs.appendFileSync(path.join(subject, "Domácí úlohy/Zadání_1_domácí_úlohy/index.md"), "\nMOJE\n");
			fs.appendFileSync(path.join(subject, BASE, "index.md"), "\nMOJE\n");
		},
	},
	{
		name: "edited-pdf-and-user-appended-pdf",
		mutateInput: (input) => {
			input.write(`${BASE}/${PDF2}`, "%PDF-1.4\nchanged upstream\n");
		},
		edit: (subject) => {
			fs.appendFileSync(path.join(subject, BASE, PDF3), "\nUSER EDIT");
		},
	},
];

/** (a) A fresh import of the same input by each CLI, once with `--json` and once with `--json --events`. */
async function freshImport(sc: Scenario) {
	const input = collection();
	sc.mutateInput?.(input);
	const outcome = async (bin: string) => {
		const work = new FixtureDir();
		work.write("outside.md", "outside\n");
		const [json, events] = [work.join("json"), work.join("events")];
		for (const subject of [json, events]) {
			sc.pre?.(subject, work.path);
			if (sc.editAlsoFresh) sc.edit?.(subject, work.path);
		}
		const normalize = normalizer([events, "<D>"], [json, "<D>"], [work.path, "<W>"]);
		const jsonRun = await run(bin, importArgs(input, json, false), normalize);
		const eventsRun = await run(bin, importArgs(input, events, true), normalize);
		return {
			jsonRun,
			eventsRun,
			jsonTree: tree(json, work.path),
			eventsTree: tree(events, work.path),
			outside: fs.readFileSync(work.join("outside.md"), "utf8"),
		};
	};
	return { rust: await outcome(RUST), ts: await outcome(TS) };
}

/** (b) `first` imports, then `first` and `second` each re-import a copy of that state (after upstream and user changes). */
async function reimport(first: string, second: string, sc: Scenario) {
	const input = collection();
	const work = new FixtureDir();
	work.write("outside.md", "outside\n");
	const subject = work.join("2026-2027/winter/IAL-Algoritmy");
	sc.pre?.(subject, work.path);
	const initial = await run(first, importArgs(input, subject, false), normalizer([work.path, "<W>"]));
	sc.mutateInput?.(input);
	sc.edit?.(subject, work.path);
	const [reference, reimported] = [work.join("reference"), work.join("reimported")];
	copy(subject, reference);
	copy(subject, reimported);
	const same = await run(first, importArgs(input, reference, false), normalizer([reference, "<D>"], [work.path, "<W>"]));
	const cross = await run(second, importArgs(input, reimported, false), normalizer([reimported, "<D>"], [work.path, "<W>"]));
	return {
		initial,
		same,
		cross,
		sameTree: tree(reference, work.path),
		crossTree: tree(reimported, work.path),
		outside: fs.readFileSync(work.join("outside.md"), "utf8"),
	};
}

const ok = (r: Run, what: string): void => {
	expect(r.status, `${what}: ${JSON.stringify(r.lines)}${r.stderr}`).toBe(0);
	expect(r.lines.at(-1)?.ok, what).toBe(true);
};

suite("cross_saved_scenarios", () => {
	for (const sc of SCENARIOS) {
		it(
			`fresh_import_rust_equals_ts_${sc.name}`,
			async () => {
				const { rust, ts } = await freshImport(sc);
				for (const [label, r] of [["rust", rust], ["ts", ts]] as const) {
					if (sc.refused) {
						expect(r.jsonRun.status, `${label} must refuse`).not.toBe(0);
						expect(r.jsonRun.lines.at(-1)?.ok, label).toBe(false);
						expect(r.outside, `${label} wrote through the symlink`).toBe("outside\n");
					} else {
						ok(r.jsonRun, `${label} --json`);
						ok(r.eventsRun, `${label} --json --events`);
					}
				}
				expect(ts.jsonTree, "tree").toEqual(rust.jsonTree);
				expect(ts.eventsTree, "events tree").toEqual(rust.eventsTree);
				expect({ status: ts.jsonRun.status, lines: ts.jsonRun.lines }, "--json").toEqual({
					status: rust.jsonRun.status,
					lines: rust.jsonRun.lines,
				});
				expect({ status: ts.eventsRun.status, lines: ts.eventsRun.lines }, "--json --events").toEqual({
					status: rust.eventsRun.status,
					lines: rust.eventsRun.lines,
				});
				if (!sc.refused) expect(rust.eventsRun.lines.length, "events precede the envelope").toBeGreaterThan(1);
			},
			TIMEOUT,
		);

		for (const [name, first, second] of [
			["forward_rust_import_then_ts_reimport", RUST, TS],
			["reverse_ts_import_then_rust_reimport", TS, RUST],
		] as const) {
			it(
				`${name}_${sc.name}`,
				async () => {
					const r = await reimport(first, second, sc);
					if (sc.refused) {
						expect(r.initial.status).not.toBe(0);
						expect(r.cross.status, "re-import refused").toBe(r.same.status);
						expect(r.outside).toBe("outside\n");
					} else {
						ok(r.initial, "first import");
						ok(r.same, "self re-import");
						ok(r.cross, "cross re-import");
					}
					const label = `${path.basename(second)} re-import differs from ${path.basename(first)}'s own`;
					expect(r.crossTree, label).toEqual(r.sameTree);
					expect(r.cross.lines, `${label} (envelope)`).toEqual(r.same.lines);
				},
				TIMEOUT,
			);
		}
	}
});
