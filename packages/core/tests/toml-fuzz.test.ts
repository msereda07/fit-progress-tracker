// Differential fuzz: random operation sequences are applied with Rust `toml_edit` (through the
// tools/toml-fuzz binary, which calls the crate's public storage::manifest functions) and with
// the TS core; the resulting bytes and the per-operation ok/error outcomes must be identical.
//
// Build the Rust side once (never inside the repo):
//   CARGO_TARGET_DIR=/tmp/fpt-toml-fuzz-target cargo build --manifest-path tools/toml-fuzz/Cargo.toml
// FPT_TOML_FUZZ_BIN overrides the default binary path.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeRoot } from "./helpers";
import { type Op, type Outcome, runTs } from "./toml-ops";

const DEFAULT_BIN = "/tmp/fpt-toml-fuzz-target/debug/toml-fuzz";
const BIN = process.env.FPT_TOML_FUZZ_BIN ?? DEFAULT_BIN;
const built = existsSync(BIN);
const SEQUENCES = 1000;
const SEED = 0xf17c0de;

const COMMENTED =
	"# student notes\ncode = 'IZP'\ntitle = 'Intro' # course\nprogress = 'old' # keep\n[[sections]]\nid = 'week'\ntitle = 'Week'\n[[sections]]\nid = \"lectures\"\ntitle = \"Lectures\" # double quoted\n[[items]]\nid = 'manual-1'\nsection = 'week'\nkind = 'task'\ntitle = 'Study'\nextra = 'preserve' # hand note\nrating = 0 # my weight\ndone = false\n[[items]]\nid = 'manual-2'\nsection = 'week'\nkind = 'task'\ntitle = 'Other'\nrating = 11\ndone = false # hand edit\n[[items]]\nid = 'lec-1'\nsection = 'lectures'\nkind = 'file'\ntitle = 'Slides'\npath = 'lectures/slides.pdf'\ndone = true\n[future]\nnotes = 'leave alone'\n";

const PLANNED =
	"code = 'IZP'\ntitle = 'Intro'\n[[sections]]\nid = 'week'\ntitle = 'Week'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\nrating = 7 # inactive\ndone = false\nsubtasks = [] # planned work\n[[items]]\nid = 'two'\nsection = 'week'\nkind = 'task'\ntitle = 'Reading'\ndone = true # finished\nsubtasks = []\n[[items]]\nid = 'three'\nsection = 'week'\nkind = 'task'\ntitle = 'Quiz'\nrating = 3\ndone = false\n";

const NESTED =
	"# student\ncode = 'IZP'\ntitle = 'Intro'\nprogress = '[##        ] 20%' # stale\nunrated = 3\n[[sections]]\nid = 'week'\ntitle = 'Week'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\ndone = false # keep\nprogress = 'stale'\n[[items.subtasks]]\ntitle = 'Research'\nrating = 2 # two\ndone = false\n[[items.subtasks.subtasks]]\ntitle = 'Read'\nrating = 5\ndone = true # read it\n[[items.subtasks.subtasks.subtasks]]\ntitle = 'Chapter'\ndone = false # deepest\n[[items.subtasks.subtasks.subtasks]]\ntitle = 'Appendix'\nrating = 1\ndone = true\n[[items.subtasks.subtasks]]\ntitle = 'Notes'\ndone = false\n[[items.subtasks]]\ntitle = 'Write'\ndone = false\nsubtasks = [] # to be planned\n[[items]]\nid = 'two'\nsection = 'week'\nkind = 'task'\ntitle = 'Other'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\nrating = 4\ndone = false\n";

const MINIMAL = "code = 'IZP'\ntitle = 'Intro'\n[[sections]]\nid = 'week'\ntitle = 'Week'\n";
const CRLF = NESTED.replaceAll("\n", "\r\n");
const NO_FINAL_NEWLINE = COMMENTED.replace(/\n$/, "");
const MIXED_NEWLINES =
	"code = 'IZP' # mixed\ntitle = 'Intro'\r\nnotes = '''a\r\nb'''\r\ndesc = \"\"\"x\r\ny \\\r\n   z\"\"\" # c\r\ntags = [\r\n  'a', # c\r\n  'b',\r\n]\r\n[[sections]]\nid = 'week'\r\ntitle = 'Week'\n[[items]]\r\nid = 'project'\nsection = 'week'\r\nkind = 'task'\ntitle = 'Project'\r\nrating = 2\ndone = false # keep\r\n[[items.subtasks]]\r\ntitle = 'Read'\ndone = true\r\n";

// Dotted keys on items and subtasks, interleaved with plain keys, comments and a stale leaf `progress`.
const DOTTED =
	"code = 'IZP'\ntitle = 'Intro'\n[[sections]]\nid = 'week'\ntitle = 'Week'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\nmeta.x = 1\nrating = 4\nmeta.y = 2 # second\ndone = false\n# why\nprogress = 'old'\n[[items.subtasks]]\ntitle = 'Read'\ndone = false\na.b = 1\nrating = 2\na.c.d = 3\na.b2 = 4\n[[items]]\nid = 'two'\nsection = 'week'\nkind = 'task'\ntitle = 'Reading'\ndone = true\nextra.k = 'v'\n";

// Sibling sub-tables after items, including one behind a planned `subtasks = []`.
const META =
	"code = 'IZP'\ntitle = 'Intro'\n[[sections]]\nid = 'week'\ntitle = 'Week'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\ndone = false\n[items.meta]\nnote = 'hand'\n[[items]]\nid = 'two'\nsection = 'week'\nkind = 'task'\ntitle = 'Reading'\ndone = false\nsubtasks = [] # planned\n[items.meta]\nz = 1\n[[items]]\nid = 'three'\nsection = 'week'\nkind = 'task'\ntitle = 'Quiz'\nrating = 3\ndone = false\n";

// Quoted and spaced header keys, with a later header spelled differently.
const QUOTED =
	"code = 'IZP'\ntitle = 'Intro'\n[[sections]]\nid = 'week'\ntitle = 'Week'\n[[ \"items\" ]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\ndone = false\n[[ items . 'subtasks' ]]\ntitle = 'Read'\nrating = 2\ndone = false\n[[items]]\nid = 'two'\nsection = 'week'\nkind = 'task'\ntitle = 'Reading'\ndone = false\n[[ \"items\" ]]\nid = 'three'\nsection = 'week'\nkind = 'task'\ntitle = 'Quiz'\nrating = 3\ndone = true\n";

// Tables named like the fields a refresh sets: `[items.progress]`, root `[progress]` and `[unrated]`.
const PROGRESS_TABLES =
	"code = 'IZP'\ntitle = 'Intro'\n[[sections]]\nid = 'week'\ntitle = 'Week'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\ndone = false\n[items.progress]\nx = 1\n[[items.subtasks]]\ntitle = 'Read'\ndone = false\n[items.progress.deep]\nz = 1\n[[items]]\nid = 'two'\nsection = 'week'\nkind = 'task'\ntitle = 'Reading'\nrating = 2\ndone = true\n# trailing\n[items.progress]\nx = 2\n[progress]\ny = 1\n[unrated]\nz = 1\n";

// A valid imported-artifacts section, after and interleaved with the items.
const ARTIFACTS =
	"code = 'IZP'\ntitle = 'Intro'\n[moodle]\nsource_id = 'c1'\n[[sections]]\nid = 'week'\ntitle = 'Week'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\ndone = false\n[[artifacts]]\nid = 'a1'\nowner_source_id = 'c1'\nwork_item_id = 'project'\nsource_url = 'https://m.example/a1.pdf'\nstatus = 'local'\n[[artifacts.versions]]\npath = 'f.pdf'\nsource_baseline = 'b1'\nrendered_baseline = 'b2'\n[[items]]\nid = 'two'\nsection = 'week'\nkind = 'task'\ntitle = 'Reading'\nrating = 2\ndone = false\n[[artifacts]]\nid = 'a2'\nowner_source_id = 'c1:cm:7'\nsource_url = 'https://m.example/a2.pdf'\nstatus = 'failed'\n";

const MANIFESTS: readonly (readonly [string, string])[] = [
	["commented", COMMENTED],
	["planned", PLANNED],
	["nested", NESTED],
	["minimal", MINIMAL],
	["crlf", CRLF],
	["no-final-newline", NO_FINAL_NEWLINE],
	["mixed-newlines", MIXED_NEWLINES],
	["dotted-keys", DOTTED],
	["sibling-tables", META],
	["quoted-headers", QUOTED],
	["progress-tables", PROGRESS_TABLES],
	["artifacts", ARTIFACTS],
];

/** Deterministic PRNG (mulberry32). */
function prng(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function generate(random: () => number): Op[] {
	const int = (n: number): number => Math.floor(random() * n);
	const pick = <T>(values: readonly T[]): T => values[int(values.length)] as T;
	let counter = 0;
	const itemTitles = ["Project", "Study", "Other", "Reading", "Quiz", "Slides"];
	const subTitles = ["Read", "Write", "Chapter", "Research", "Notes"];
	const sections = ["week", "lectures", "nope"];
	const added: string[] = [];
	const target = (): string => {
		const roll = random();
		if (roll < 0.2) return pick(["manual-1", "manual-2", "lec-1", "project", "two", "three", `manual-${1 + int(6)}`]);
		if (roll < 0.4) return pick(itemTitles);
		if (roll < 0.62) return `${pick(itemTitles)}/${pick(subTitles)}`;
		if (roll < 0.72) return `${pick(itemTitles)}/${pick(subTitles)}/${pick(subTitles)}`;
		if (roll < 0.78) return `${pick(itemTitles)}/${pick(subTitles)}/${pick(subTitles)}/${pick(subTitles)}`;
		if (roll < 0.9) return pick(["1", "2", "3", "0", "1.1", "1.2", "2.1", "1.1.1", "1.1.1.1", "1.1.1.2", "1.1.2", "4.4"]);
		if (roll < 0.95 && added.length > 0) return pick(added);
		return pick(["", "a//b", "Project/", "/Project", "week", "Missing", "01"]);
	};
	const section = (): string | null => (random() < 0.45 ? null : random() < 0.85 ? "week" : pick(sections));
	const inSection = (): string => (random() < 0.85 ? "week" : pick(sections));
	const count = 1 + int(20);
	const ops: Op[] = [];
	for (let i = 0; i < count; i++) {
		const roll = random();
		if (roll < 0.2) {
			ops.push({ op: "rate", section: section(), target: target(), weight: pick([0, 1, 2, 3, 5, 8, 13, 20, 1000000, -1]) });
		} else if (roll < 0.4) {
			ops.push({ op: "done", section: section(), target: target(), done: random() < 0.5 });
		} else if (roll < 0.52) {
			const title = random() < 0.2 ? pick([...itemTitles, ""]) : `Item ${counter++}`;
			if (title !== "") added.push(title);
			ops.push({
				op: "add_item",
				section: inSection(),
				kind: pick(["task", "file", "note"]),
				title,
				path: random() < 0.75 ? null : pick(["notes/a.md", "notes/b.md", "lectures/slides.pdf"]),
			});
		} else if (roll < 0.77) {
			const title = random() < 0.35 ? pick([...subTitles, "", " ", "a/b"]) : `Sub ${counter++}`;
			if (title.trim() !== "" && !title.includes("/")) added.push(`${pick(itemTitles)}/${title}`);
			ops.push({
				op: "add_subtask",
				section: inSection(),
				target: target(),
				title,
				weight: random() < 0.5 ? null : pick([0, 1, 4, 9, -1]),
			});
		} else if (roll < 0.83) {
			ops.push({ op: "add_section", title: pick(["Week 2", "Lab", "Exam-prep", "Lectures", "Week", "bad/char", "!!!", `Sec ${counter++}`]) });
		} else {
			ops.push({ op: "refresh" });
		}
	}
	return ops;
}

function firstDifference(a: string, b: string): string {
	let i = 0;
	while (i < a.length && i < b.length && a[i] === b[i]) i++;
	const show = (text: string): string => JSON.stringify(text.slice(Math.max(0, i - 60), i + 80));
	return `first byte difference at ${i}\n rust: ${show(a)}\n  ts : ${show(b)}`;
}

function runRust(manifest: string, ops: readonly Op[]): Outcome {
	const result = spawnSync(BIN, [], { input: JSON.stringify({ manifest, ops }), maxBuffer: 64 * 1024 * 1024 });
	if (result.status === 3) return { bytes: "", lines: ["load-error"] };
	if (result.status !== 0) throw new Error(`toml-fuzz exited ${result.status}: ${result.stderr.toString()}`);
	return { bytes: result.stdout.toString("utf8"), lines: result.stderr.toString("utf8").split("\n").filter((line) => line !== "") };
}

describe.skipIf(!built)(
	built
		? "TOML differential fuzz (Rust toml_edit vs TomlDocument)"
		: `TOML differential fuzz SKIPPED: Rust binary not built at ${BIN} (build tools/toml-fuzz with CARGO_TARGET_DIR=/tmp/fpt-toml-fuzz-target, or set FPT_TOML_FUZZ_BIN)`,
	() => {
		it(`${SEQUENCES} seeded sequences give identical bytes and outcomes`, () => {
			const random = prng(SEED);
			const path = join(makeRoot(), "IZP.toml");
			const failures: string[] = [];
			let errors = 0;
			let total = 0;
			for (let i = 0; i < SEQUENCES; i++) {
				const [name, manifest] = MANIFESTS[i % MANIFESTS.length] as readonly [string, string];
				const ops = generate(random);
				const rust = runRust(manifest, ops);
				const ts = runTs(path, manifest, ops);
				// A starting manifest that does not load would make every sequence compare "load-error" with itself.
				if (rust.lines[0] === "load-error" || ts.lines[0] === "load-error") failures.push(`manifest "${name}" does not load`);
				total += ops.length;
				errors += ts.lines.filter((line) => line.startsWith("err:")).length;
				if (rust.bytes !== ts.bytes || JSON.stringify(rust.lines) !== JSON.stringify(ts.lines)) {
					failures.push(
						`sequence ${i} on "${name}"\nops: ${JSON.stringify(ops)}\nrust outcomes: ${JSON.stringify(rust.lines)}\n ts  outcomes: ${JSON.stringify(ts.lines)}\n${firstDifference(rust.bytes, ts.bytes)}`,
					);
				}
			}
			expect(failures.length, failures.slice(0, 3).join("\n\n=====\n")).toBe(0);
			// Guard against a generator that mostly errors (nothing to compare) or never errors.
			expect(errors).toBeGreaterThan(total / 20);
			expect(errors).toBeLessThan(total * 0.6);
		}, 600_000);
	},
);
