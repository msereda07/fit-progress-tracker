// Shared helpers for the import golden tests: inputs as the Rust golden generator (tools/rust-golden)
// enumerates them, synthetic wrappers, model JSON and canonical JSON like tools/rust-golden/src/canon.rs.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Activity, Course, Diagnostic, FileReference, Section, Source } from "../src/import/model";
import { byteCompare, sortedKeys } from "../src/shared/text";

export const REPO = path.resolve(__dirname, "../../..");
/** `FPT_GOLDENS` points the golden tests at a (mutated) copy of tests/goldens. */
export const GOLDENS = process.env.FPT_GOLDENS ?? path.join(REPO, "tests/goldens");
export const FIXTURES = path.join(REPO, "tests/fixtures/moodle");
export const ORIGIN = "https://moodle.vut.cz";
export const COURSE = "302503";

export interface Input {
	id: string;
	fixture: boolean;
	templated: boolean;
	html: string;
}

export function loadInputs(): Input[] {
	const out: Input[] = [];
	const files = fs
		.readdirSync(FIXTURES)
		.filter((f) => f.endsWith(".html"))
		.sort(byteCompare);
	for (const f of files) out.push({ id: f.slice(0, -5), fixture: true, templated: false, html: fs.readFileSync(path.join(FIXTURES, f), "utf8") });
	const index = JSON.parse(fs.readFileSync(path.join(GOLDENS, "corpus/index.json"), "utf8")) as { file: string; templated: boolean }[];
	for (const e of index) {
		out.push({
			id: e.file.replace(/\.html$/, ""),
			fixture: false,
			templated: e.templated,
			html: fs.readFileSync(path.join(GOLDENS, "corpus", e.file), "utf8"),
		});
	}
	return out;
}

/** tests/support/mod.rs `FixtureDir` + `collection()`: the saved IAL collection in a fresh temp dir. */
export class FixtureDir {
	readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), "fpt-moodle-"));
	write(rel: string, bytes: string | Uint8Array): void {
		const full = path.join(this.dir, rel);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, bytes);
	}
	remove(): void {
		fs.rmSync(this.dir, { recursive: true, force: true });
	}
}
export function fixture(name: string): string {
	return fs.readFileSync(path.join(FIXTURES, name), "utf8");
}
export function collection(): FixtureDir {
	const d = new FixtureDir();
	d.write("course.html", fixture("ial-course.html"));
	d.write("Přednášky/section.html", fixture("ial-section.html"));
	d.write("Přednášky/Prezentace k přednáškám/activity.html", fixture("ial-presentations.html"));
	d.write("Domácí úlohy/Zadání_1_domácí_úlohy/activity.html", fixture("ial-assignment.html"));
	for (const name of ["01_2026_Uvod_a_slozitost.pdf", "02_2026_ADT_seznamy.pdf", "03_2026_Zasobnik_fronta.pdf"]) {
		d.write(`Přednášky/Prezentace k přednáškám/${name}`, `%PDF-1.4\n${name}\n`);
	}
	return d;
}

export function readGolden(rel: string): string {
	return fs.readFileSync(path.join(GOLDENS, rel), "utf8");
}

export function synActivity(html: string): Activity {
	return {
		source: { id: `moodle:${ORIGIN}:course:${COURSE}:cm:712826`, url: `${ORIGIN}/mod/page/view.php?id=712826` },
		title: "Synthetic activity",
		kind: "page",
		inline_html: "",
		detail_html: html,
		capture: null,
		files: [],
	};
}

export function synCourse(html: string): Course {
	const cid = `moodle:${ORIGIN}:course:${COURSE}`;
	const curl = `${ORIGIN}/course/view.php?id=${COURSE}`;
	const page: Activity = { ...synActivity(""), inline_html: html, detail_html: null };
	const label: Activity = {
		source: { id: `${cid}:cm:712827`, url: `${curl}#module-712827` },
		title: "Synthetic label",
		kind: "label",
		inline_html: html,
		detail_html: null,
		capture: null,
		files: [],
	};
	return {
		source: { id: cid, url: curl },
		code: "IAL",
		title: "Synthetic course",
		input_dir: null,
		direct_files: new Map(),
		sections: [
			{
				source: { id: `${cid}:section:1`, url: `${ORIGIN}/course/section.php?id=1` },
				title: "Synthetic section",
				summary_html: html,
				capture_dir: null,
				activities: [page, label],
			},
		],
		diagnostics: [],
	};
}

// ---------- model JSON (tools/rust-golden/src/main.rs) ----------

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

function rel(p: string, root: string | undefined): string {
	if (root !== undefined && (p === root || p.startsWith(`${root}/`))) return p === root ? "$ROOT" : `$ROOT/${p.slice(root.length + 1)}`;
	return p;
}
const optPath = (p: string | null, root?: string): Json => (p === null ? null : rel(p, root));
export const srcJson = (s: Source): Json => ({ id: s.id, url: s.url });
export const fileJson = (f: FileReference): Json => ({ source: srcJson(f.source), owner_id: f.owner_id, label: f.label });
export const diagJson = (d: Diagnostic): Json => ({ source_id: d.source_id, code: d.code, message: d.message });
export function activityJson(a: Activity, root?: string): Json {
	return {
		source: srcJson(a.source),
		title: a.title,
		kind: a.kind,
		inline_html: a.inline_html,
		detail_html: a.detail_html,
		capture: optPath(a.capture, root),
		files: a.files.map(fileJson),
	};
}
export function sectionJson(s: Section, root?: string): Json {
	return {
		source: srcJson(s.source),
		title: s.title,
		summary_html: s.summary_html,
		capture_dir: optPath(s.capture_dir, root),
		activities: s.activities.map((a) => activityJson(a, root)),
	};
}
export function directJson(c: Course): Json {
	const out: { [k: string]: Json } = {};
	for (const k of sortedKeys(c.direct_files)) out[k] = (c.direct_files.get(k) ?? []).map(fileJson);
	return out;
}
export function courseJson(c: Course, root?: string): Json {
	return {
		source: srcJson(c.source),
		code: c.code,
		title: c.title,
		input_dir: optPath(c.input_dir, root),
		direct_files: directJson(c),
		sections: c.sections.map((s) => sectionJson(s, root)),
		diagnostics: c.diagnostics.map(diagJson),
	};
}

// ---------- canonical JSON (canon.rs) ----------

function str(s: string): string {
	let out = '"';
	for (const ch of s) {
		const c = ch.codePointAt(0) ?? 0;
		if (ch === '"') out += '\\"';
		else if (ch === "\\") out += "\\\\";
		else if (ch === "\n") out += "\\n";
		else if (ch === "\r") out += "\\r";
		else if (ch === "\t") out += "\\t";
		else if (ch === "\b") out += "\\b";
		else if (ch === "\f") out += "\\f";
		else if (c < 0x20) out += `\\u${c.toString(16).padStart(4, "0")}`;
		else out += ch;
	}
	return `${out}"`;
}

function write(v: Json, indent: number): string {
	if (v === null) return "null";
	if (typeof v === "boolean") return v ? "true" : "false";
	if (typeof v === "number") return String(v);
	if (typeof v === "string") return str(v);
	const pad = " ".repeat(indent + 2);
	if (Array.isArray(v)) {
		if (v.length === 0) return "[]";
		return `[\n${v.map((x) => pad + write(x, indent + 2)).join(",\n")}\n${" ".repeat(indent)}]`;
	}
	const keys = Object.keys(v).sort(byteCompare);
	if (keys.length === 0) return "{}";
	return `{\n${keys.map((k) => `${pad}${str(k)}: ${write(v[k] as Json, indent + 2)}`).join(",\n")}\n${" ".repeat(indent)}}`;
}

export function canon(v: Json): string {
	return `${write(v, 0)}\n`;
}

/** First differing line of two texts, for failure messages. */
export function firstDiff(expected: string, actual: string): string {
	const e = expected.split("\n");
	const a = actual.split("\n");
	let i = 0;
	while (i < e.length && e[i] === a[i]) i++;
	return `line ${i + 1}: expected ${JSON.stringify(e.slice(Math.max(0, i - 1), i + 2))} got ${JSON.stringify(a.slice(Math.max(0, i - 1), i + 2))}`;
}

export type Result<T> = { ok: T } | { error: string };
export function attempt<T>(f: () => T): Result<T> {
	try {
		return { ok: f() };
	} catch (e) {
		return { error: e instanceof Error ? e.message : String(e) };
	}
}
