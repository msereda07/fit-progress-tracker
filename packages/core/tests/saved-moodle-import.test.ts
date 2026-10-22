// Port of tests/moodle_import.rs. Each Rust #[test] spawns the binary; here it is the TS CLI
// (packages/cli/bin/fit-progress-tracker) unless FPT_BIN names another build, e.g. the Rust one.
// Library calls of the Rust tests use the TS ports of the same functions.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { collection, FixtureDir, fixture, REPO, readText, snapshot, strictUtf8, type CliOutput } from "../../harness/src/index";
import { importSaved } from "../src/import/saved";
import { renderCourse } from "../src/import/markdown";
import { readCourseHtml } from "../src/import/moodle";
import { relativeFile } from "../src/storage/discovery";
import { artifact as artifactOf } from "../src/storage/import";
import { load as loadManifest } from "../src/storage/manifest";
import { refreshProgress } from "../src/storage/progress";
import { Table, TomlDocument } from "../src/toml/document";

const BIN = process.env.FPT_BIN ?? path.join(REPO, "packages/cli/bin/fit-progress-tracker");

/** `import(input, destination)` of the Rust test: stdin is null, output is captured. */
function importMoodle(input: string, destination: string): CliOutput {
	const result = spawnSync(
		BIN,
		["--root", input, "import-moodle", "--html", path.join(input, "course.html"), "--destination", destination],
		{ stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 },
	);
	if (result.error) throw result.error;
	return {
		status: result.status,
		stdout: result.stdout.toString("utf8"),
		stderr: result.stderr.toString("utf8"),
		stdoutBytes: result.stdout,
		stderrBytes: result.stderr,
	};
}

/** Rust `str::replace`: every occurrence, replacement taken literally. */
function rep(text: string, from: string, to: string): string {
	return text.replaceAll(from, () => to);
}

/** Rust `Option::unwrap`. */
function must<T>(value: T | undefined | null): T {
	if (value === undefined || value === null) throw new Error("called `Option::unwrap()` on a `None` value");
	return value;
}

const aot = (t: Table, key: string): Table[] => must(t.aot(key));

function load(file: string): TomlDocument {
	return loadManifest(file).doc;
}

/** Printed text of a sub-table tree (toml_edit prints header, entries, then nested tables). */
function dump(t: Table): string {
	const nested = [...t.children.values()].flatMap((c) => (Array.isArray(c) ? c : [c]));
	return t.header + t.lines.map((l) => l.raw).join("") + nested.map(dump).join("");
}

/** Rust `table.get(key).map(ToString::to_string)`. */
function itemText(t: Table, key: string): string | undefined {
	if (!t.has(key)) return undefined;
	const own = t.lines
		.filter((l) => l.path?.[0] === key)
		.map((l) => l.raw)
		.join("");
	const child = t.children.get(key);
	return own + (child === undefined ? "" : (Array.isArray(child) ? child : [child]).map(dump).join(""));
}

const sourceIdOf = (t: Table): string | undefined => t.str("source_id");

// Keep the legacy source/rendered history intact; only future semantic evidence
// is removed. This must never manufacture an old baseline from incoming bytes.
function phase04Legacy(doc: TomlDocument, root: string): void {
	const strip = (t: Table): void => {
		const keys = new Set<string>();
		for (const line of t.lines) if (line.path !== undefined) keys.add(must(line.path[0]));
		for (const key of t.children.keys()) keys.add(key);
		for (const key of keys) {
			if (!(key.startsWith("semantic_") || key.includes("provenance") || key === "source_kind")) continue;
			if (key === "semantic_baseline") {
				const p = t.str(key);
				if (p !== undefined) {
					const full = relativeFile(root, p);
					if (fs.existsSync(full)) fs.rmSync(full);
				}
			}
			doc.remove(t, key);
		}
	};
	const artifacts = doc.root.aot("artifacts");
	if (artifacts !== undefined) {
		for (const artifact of artifacts) {
			strip(artifact);
			for (const rows of ["versions", "candidates"]) {
				const versions = artifact.aot(rows);
				if (versions !== undefined) for (const version of versions) strip(version);
			}
		}
	}
}

function phase04Baselines(root: string): Map<string, Buffer> {
	return new Map([...snapshot(root)].filter(([p]) => p.includes(".fit-upstream-") || p.includes(".fit-rendered-")));
}

function phase04Pending(artifact: Table, kind: string): boolean {
	return (artifact.aot("reviews") ?? []).some((r) => r.str("kind") === kind && r.str("state") === "pending");
}

describe("moodle_import", () => {
	it("should_phase04_legacy_refresh_cli", () => {
		const input = collection();
		const output = new FixtureDir();
		const out = output.path;
		expect(importMoodle(input.path, out).status).toBe(0);
		const file = path.join(out, "IAL.toml");
		const doc = load(file);
		phase04Legacy(doc, out);
		const item = must(aot(doc.root, "items").find((t) => t.str("kind") === "note"));
		const id = must(item.str("id"));
		const source = must(item.str("source_id"));
		const oldPath = must(item.str("path"));
		doc.setValue(item, "rating", 7n);
		doc.setValue(item, "done", true);
		doc.setValue(item, "private", "my exact state");
		if (item.has("subtasks")) doc.remove(item, "subtasks");
		const child0 = doc.pushTable(item, "subtasks", [
			["id", "child"],
			["title", "Study"],
			["rating", 3n],
			["done", true],
		]);
		doc.pushTable(child0, "subtasks", [
			["id", "leaf"],
			["title", "Proof"],
			["rating", 5n],
			["done", true],
		]);
		refreshProgress(doc);
		fs.writeFileSync(file, rep(doc.toString(), "rating = 7", "rating = 7 # keep this comment"));
		const local = Buffer.from("# Personal annotations\n\nDo not replace: č, `a  b`.\n", "utf8");
		fs.writeFileSync(path.join(out, oldPath), local);
		const persistedOld = load(file);
		const oldItems = itemText(persistedOld.root, "items");
		const oldArtifacts = aot(doc.root, "artifacts").map((t) => ({ id: must(t.str("id")), text: new Map(["path", "versions", "source_baseline", "rendered_baseline", "reviews"].map((k) => [k, itemText(t, k)])) }));
		const baselines = phase04Baselines(out);
		expect(baselines.size).not.toBe(0);
		expect([...baselines.values()].some((b) => b.toString("utf8").includes("nezasahujte"))).toBe(true);
		const repeated = importMoodle(input.path, out);
		expect(repeated.status, repeated.stderr).toBe(0);
		const reconciled = load(file);
		expect(itemText(reconciled.root, "items")).toBe(oldItems);
		for (const old of oldArtifacts) {
			const now = must(artifactOf(reconciled, old.id));
			for (const key of ["path", "versions", "source_baseline", "rendered_baseline", "reviews"]) {
				expect(itemText(now, key), `first Unknown must freeze ${key}`).toBe(old.text.get(key));
			}
		}
		const missing: string[] = [];
		if (!aot(reconciled.root, "artifacts").some((t) => t.str("comparison_status") === "unverified")) {
			missing.push("lossy legacy repeat lacks comparison-unverified attention");
		}
		const firstUnknown = snapshot(out);
		expect(importMoodle(input.path, out).status).toBe(0);
		expect(snapshot(out), "second Unknown repeat must converge without adoption").toEqual(firstUnknown);

		// Change study text first, without a formatting refresh supplying a new baseline.
		input.write("Domácí úlohy/Zadání_1_domácí_úlohy/activity.html", rep(fixture("moodle/ial-assignment.html"), "nezasahujte", "neměňte"));
		expect(importMoodle(input.path, out).status).toBe(0);
		const after = load(file);
		const items = aot(after.root, "items");
		const same = items.filter((t) => t.str("source_id") === source);
		expect(same.length).toBe(1);
		const only = must(same[0]);
		expect(only.str("id")).toBe(id);
		expect(only.value("rating")).toBe(7n);
		expect(only.bool("done")).toBe(true);
		const child = must(aot(only, "subtasks")[0]);
		expect(child.str("id")).toBe("child");
		expect(child.value("rating")).toBe(3n);
		expect(child.bool("done")).toBe(true);
		const leaf = must(aot(child, "subtasks")[0]);
		expect(leaf.str("id")).toBe("leaf");
		expect(leaf.value("rating")).toBe(5n);
		expect(leaf.bool("done")).toBe(true);
		const newest = must(only.str("path"));
		expect(newest).not.toBe(oldPath);
		expect(newest.endsWith("-2.md"), newest).toBe(true);
		expect(readText(path.join(out, newest))).toContain("neměňte");
		expect(fs.readFileSync(path.join(out, oldPath))).toEqual(local);
		for (const [p, bytes] of baselines) expect(fs.readFileSync(path.join(out, p))).toEqual(bytes);
		const artifact = must(aot(after.root, "artifacts").find((t) => t.str("work_item_id") === id));
		if (!phase04Pending(artifact, "conflict")) missing.push("first changed legacy note lacks persistent conflict review");
		const changed = snapshot(out);
		expect(importMoodle(input.path, out).status).toBe(0); // new process/reload
		expect(snapshot(out)).toEqual(changed);
		const persisted = readText(file);
		expect(persisted).toContain("rating = 7 # keep this comment");
		expect(persisted).toContain('private = "my exact state"');

		input.write(
			"Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
			rep(rep(fixture("moodle/ial-assignment.html"), "nezasahujte", "neměňte"), "<p>", "<p class='decoration' style='color:red'>"),
		);
		expect(importMoodle(input.path, out).status).toBe(0);
		expect(snapshot(out), "formatting-only must preserve pending state and bytes").toEqual(changed);
		expect(missing.length, missing.join("; ")).toBe(0);
	});

	it("should_phase04_linkonly_target_cli", () => {
		const missing: string[] = [];
		const collisions: [string, string][] = [];
		const cases: [string, string, string, string, string, boolean][] = [
			["external target", "https://external.example/A", "https://external.example/B", "Link", "Link", false],
			["fragment", "https://external.example/A#one", "https://external.example/A#two", "Link", "Link", false],
			["title only", "https://external.example/A", "https://external.example/A", "Authored", "Renamed", false],
			["authored Label heading/link", "https://external.example/A", "https://external.example/B", "Authored", "Authored changed", true],
			["authored Label title only", "https://external.example/A", "https://external.example/A", "Authored", "Renamed", true],
		];
		for (const [kase, old, now, oldTitle, newTitle, label] of cases) {
			const input = new FixtureDir();
			const output = new FixtureDir();
			const html = (target: string, title: string): string =>
				`<!doctype html><html><head><title>IAL course</title></head><body class='course-302503' id='page-course-view-topics'><div class='page-header-headings'><h1>Algoritmy (IAL 26/27Z)</h1></div><a href='https://moodle.vut.cz/course/view.php?id=302503'>Course</a><div class='course-content'><ul><li data-for='section' data-id='141189' data-sectionname='Section'><ul><li class='activity modtype_${label ? "label" : "url"}' data-id='712824'><div data-activityname='${title}'>${
					label ? `<div class='activity-altcontent'><h3><a href='${target}'>${title}</a></h3></div>` : `<div class='activityname'><a href='${target}'>${title}</a></div>`
				}</div></li></ul></li></ul></div></body></html>`;
			input.write("course.html", html(old, oldTitle));
			if (kase === "title only" || kase === "authored Label title only") {
				const render = (body: string): string => {
					const c = readCourseHtml(body, "https://moodle.vut.cz/course/view.php?id=302503", null);
					return renderCourse(c, "IAL.md", new Map());
				};
				collisions.push([render(html(old, oldTitle)), render(html(now, newTitle))]);
			}
			const first = importMoodle(input.path, output.path);
			expect(first.status, `${kase}: ${first.stderr}`).toBe(0);
			const file = output.join("IAL.toml");
			const doc = load(file);
			phase04Legacy(doc, output.path);
			fs.writeFileSync(file, doc.toString());
			const rootId = must(must(doc.root.table("moodle")).str("root_artifact_id"));
			const root = must(must(artifactOf(doc, rootId)).str("path"));
			const baseline = phase04Baselines(output.path);
			expect([...baseline.values()].some((b) => b.toString("utf8").includes(old))).toBe(true);
			const local = Buffer.from("# Edited root\nPersonal text stays byte exact.\n", "utf8");
			fs.writeFileSync(output.join(root), local);
			input.write("course.html", html(now, newTitle));
			expect(importMoodle(input.path, output.path).status).toBe(0);
			const after = load(file);
			const artifact = must(artifactOf(after, rootId));
			expect(fs.readFileSync(output.join(root))).toEqual(local);
			for (const [p, bytes] of baseline) expect(fs.readFileSync(output.join(p))).toEqual(bytes);
			expect(itemText(after.root, "items"), `${kase}: no new completable work`).toBe(itemText(doc.root, "items"));
			if (kase === "title only" || kase === "authored Label title only") {
				if (phase04Pending(artifact, "conflict") || phase04Pending(artifact, "update")) {
					missing.push(`${kase}: ambiguous legacy incorrectly marked content`);
				}
				for (const key of ["path", "versions", "source_baseline", "rendered_baseline", "reviews"]) {
					const oldArtifact = must(artifactOf(doc, rootId));
					if (itemText(artifact, key) !== itemText(oldArtifact, key)) missing.push(`${kase}: Unknown advanced successful ${key}`);
				}
				if (artifact.str("comparison_status") !== "unverified") missing.push(`${kase}: missing comparison-unverified`);
			} else {
				expect(must(artifact.str("path")).endsWith("-2.md"), kase).toBe(true);
				if (!phase04Pending(artifact, "conflict")) missing.push(`${kase}: missing persistent conflict review`);
			}
			const changed = snapshot(output.path);
			expect(importMoodle(input.path, output.path).status).toBe(0);
			expect(snapshot(output.path), `${kase}: restart/repeat`).toEqual(changed);
		}
		expect(collisions.length).toBe(2);
		expect(collisions[0], "actual old AND new authored/generated bytes collide").toEqual(collisions[1]);
		// Fresh imports deliberately retain provenance. No fixture adoption/stripping.
		const fresh: [string, boolean, string, string, boolean][] = [
			["fresh generated rename", false, "", "", false],
			["fresh authored label rename", true, "<h3>Authored</h3>", "<h3>Renamed</h3>", true],
			["fresh authored target", true, "<a href='https://external.example/A'>Read</a>", "<a href='https://external.example/B'>Read</a>", true],
			["fresh language", true, "<pre><code class='language-rust'>a  b</code></pre>", "<pre><code class='language-python'>a  b</code></pre>", true],
			["fresh anchor", true, "<h3 id='one'>Read</h3>", "<h3 id='two'>Read</h3>", true],
			["fresh exact repeat", true, "<p>Read</p>", "<p>Read</p>", false],
		];
		for (const [kase, label, oldBody, newBody, changed] of fresh) {
			const input = new FixtureDir();
			const output = new FixtureDir();
			const html = (title: string, body: string): string =>
				`<html><head><title>IAL course</title></head><body class='course-302503' id='page-course-view-topics'><div class='page-header-headings'><h1>Algoritmy (IAL 26/27Z)</h1></div><a href='https://moodle.vut.cz/course/view.php?id=302503'>Course</a><div class='course-content'><ul><li data-for='section' data-id='141189' data-sectionname='Section'><ul><li class='activity modtype_${label ? "label" : "url"}' data-id='712824'><div data-activityname='${title}'>${
					label ? `<div class='activity-altcontent'>${body}</div>` : `<div class='activityname'><a href='https://external.example/A'>${title}</a></div>`
				}</div></li></ul></li></ul></div></body></html>`;
			input.write("course.html", html("Authored", oldBody));
			expect(importMoodle(input.path, output.path).status, kase).toBe(0);
			const file = output.join("IAL.toml");
			const old = load(file);
			const rootId = must(must(old.root.table("moodle")).str("root_artifact_id"));
			const artifact = must(artifactOf(old, rootId));
			const oldPath = must(artifact.str("path"));
			const version = must(aot(artifact, "versions")[0]);
			if (version.str("semantic_format") !== "study-source-v1") {
				missing.push(`${kase}: fresh success lacks complete semantic evidence`);
			} else {
				const p = must(version.str("semantic_baseline"));
				const evidence = TomlDocument.parse(readText(output.join(p)));
				expect(evidence.root.str("artifact_id")).toBe(rootId);
				expect(evidence.root.str("owner_source_id")).toBe(artifact.str("owner_source_id"));
				expect(evidence.root.str("publication_ref")).toBe("version:1");
				expect(aot(evidence.root, "blocks").some((b) => b.str("source_kind") === (label ? "label" : "link-only"))).toBe(true);
			}
			const local = Buffer.from("# Personal root\nDo not overwrite.\n", "utf8");
			fs.writeFileSync(output.join(oldPath), local);
			input.write("course.html", html(kase === "fresh exact repeat" ? "Authored" : "Renamed", newBody));
			const refreshed = importMoodle(input.path, output.path);
			expect(refreshed.status).toBe(0);
			if (kase === "fresh generated rename" && !refreshed.stdout.includes("organisation")) {
				missing.push(`${kase}: missing organisation report`);
			}
			const current = must(artifactOf(load(file), rootId));
			expect(fs.readFileSync(output.join(oldPath))).toEqual(local);
			if (changed && !phase04Pending(current, "conflict")) missing.push(`${kase}: missing content conflict`);
			if (!changed && (phase04Pending(current, "conflict") || phase04Pending(current, "update"))) {
				missing.push(`${kase}: false content review`);
			}
			if (changed && aot(current, "versions").length !== 2) missing.push(`${kase}: same-display change not versioned`);
			const beforeRepeat = snapshot(output.path);
			expect(importMoodle(input.path, output.path).status).toBe(0);
			expect(snapshot(output.path), `${kase}: exact known repeat`).toEqual(beforeRepeat);
		}
		expect(missing.length, missing.join("; ")).toBe(0);
	});

	it("happy_should_import_to_explicit_destination_without_semester", () => {
		const dir = collection();
		dir.write(".fpt.toml", "last_semester = [\n");
		const out = dir.join("output");
		const result = importMoodle(dir.path, out);
		expect(result.status, result.stderr).toBe(0);
		const doc = load(path.join(out, "IAL.toml"));
		expect(aot(doc.root, "sections").length).toBe(5);
		expect(aot(doc.root, "items").length).toBe(4);
		const note = readText(path.join(out, "IAL.md"));
		expect(note).toContain("12. Grafové algoritmy");
		expect(note).toContain("STUDIS");
		expect(note).toContain("01_2026_Uvod_a_slozitost.pdf)");
		expect(fs.readFileSync(dir.join(".fpt.toml"))).toEqual(Buffer.from("last_semester = [\n"));
		expect(result.stdout).toContain("offline");
	});

	it("invalid_should_reject_login_before_creating_destination", () => {
		const dir = new FixtureDir();
		dir.write("course.html", fixture("moodle/login.html"));
		const out = dir.join("output");
		expect(importMoodle(dir.path, out).status).not.toBe(0);
		expect(fs.existsSync(out)).toBe(false);
	});

	it("should_preserve_user_state_edits_and_stabilize_versions", () => {
		const dir = collection();
		const out = dir.join("output");
		fs.mkdirSync(out);
		fs.writeFileSync(path.join(out, "IAL.md"), "");
		const r = importMoodle(dir.path, out);
		expect(r.status, r.stderr).toBe(0);
		const file = path.join(out, "IAL.toml");
		const d = load(file);
		const item = must(aot(d.root, "items").find((t) => t.str("kind") === "note"));
		d.setValue(item, "rating", 7n);
		d.setValue(item, "done", true);
		d.setValue(item, "private", "mine");
		const note = must(item.str("path"));
		refreshProgress(d);
		fs.writeFileSync(file, rep(d.toString(), "rating = 7", "rating = 7 # keep"));
		fs.writeFileSync(path.join(out, note), "my annotations");
		const before = snapshot(out);
		expect(importMoodle(dir.path, out).status).toBe(0);
		expect(snapshot(out)).toEqual(before);
		dir.write("Domácí úlohy/Zadání_1_domácí_úlohy/activity.html", rep(fixture("moodle/ial-assignment.html"), "nezasahujte", "neměňte"));
		expect(importMoodle(dir.path, out).status).toBe(0);
		const changed = snapshot(out);
		expect(importMoodle(dir.path, out).status).toBe(0);
		expect(snapshot(out)).toEqual(changed);
		expect(fs.readFileSync(path.join(out, note))).toEqual(Buffer.from("my annotations"));
		expect(fs.readFileSync(path.join(out, "IAL.md"))).toEqual(Buffer.from(""));
		const manifest = readText(file);
		expect(manifest).toContain("rating = 7 # keep");
		expect(manifest).toContain('private = "mine"');
	});

	it("cycle_should_stabilize_root_activity_activity_pair_and_self_edge", () => {
		for (const kind of ["root", "pair", "self"]) {
			const dir = collection();
			const out = dir.join("output");
			const presentations = fixture("moodle/ial-presentations.html");
			const assignment = fixture("moodle/ial-assignment.html");
			const target =
				kind === "root"
					? "https://moodle.vut.cz/course/view.php?id=302503"
					: kind === "pair"
						? "https://moodle.vut.cz/mod/folder/view.php?id=712826"
						: "https://moodle.vut.cz/mod/folder/view.php?id=712821";
			const modified = rep(presentations, "Prezentace.</p>", `Prezentace. <a href='${target}'>target</a></p>`);
			dir.write("Přednášky/Prezentace k přednáškám/activity.html", modified);
			if (kind === "pair") {
				dir.write(
					"Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
					rep(assignment, "</p>", "<a href='https://moodle.vut.cz/mod/folder/view.php?id=712821'>back</a></p>"),
				);
			}
			const r = importMoodle(dir.path, out);
			expect(r.status, r.stderr).toBe(0);
			expect(r.stderr).toContain("cyclic-note-link");
			const first = snapshot(out);
			expect(importMoodle(dir.path, out).status).toBe(0);
			expect(snapshot(out)).toEqual(first);
			dir.write("Přednášky/Prezentace k přednáškám/activity.html", rep(modified, "Prezentace.", "Nové prezentace."));
			expect(importMoodle(dir.path, out).status).toBe(0);
			const changed = snapshot(out);
			expect(importMoodle(dir.path, out).status).toBe(0);
			expect(snapshot(out)).toEqual(changed);
		}
	});

	it("should_preserve_unreferenced_pdf_and_restore_generated_note", () => {
		const dir = collection();
		dir.write("Přednášky/Samostudium/Opora-IAL-2014-verze-14-N.pdf", "personal material");
		expect(importMoodle(dir.path, dir.path).status).toBe(0);
		const d = load(dir.join("IAL.toml"));
		expect(d.toString()).not.toContain("Opora");
		expect(fs.readFileSync(dir.join("Přednášky/Samostudium/Opora-IAL-2014-verze-14-N.pdf"))).toEqual(Buffer.from("personal material"));
		const moodleSource = must(d.root.table("moodle")).str("source_id");
		const root = must(must(aot(d.root, "artifacts").find((t) => t.str("owner_source_id") === moodleSource)).str("path"));
		const note = fs.readFileSync(dir.join(root));
		fs.rmSync(dir.join(root));
		expect(importMoodle(dir.path, dir.path).status).toBe(0);
		expect(fs.readFileSync(dir.join(root))).toEqual(note);
	});

	function validateLinks(root: string): void {
		for (const [p, bytes] of snapshot(root)) {
			if (!p.endsWith(".md")) continue;
			const text = strictUtf8(bytes);
			for (const after of text.split("](").slice(1)) {
				const target = must(after.split(")")[0]);
				if (target.startsWith("http") || target.startsWith("#")) continue;
				const pathPart = must(target.split("#")[0]);
				const raw = Buffer.from(pathPart, "utf8");
				const decoded: number[] = [];
				for (let i = 0; i < raw.length; i++) {
					const b = must(raw[i]);
					if (b === 0x25) {
						const hi = Number.parseInt(String.fromCharCode(must(raw[i + 1])), 16);
						const lo = Number.parseInt(String.fromCharCode(must(raw[i + 2])), 16);
						if (Number.isNaN(hi) || Number.isNaN(lo)) throw new Error(`bad percent escape in ${target}`);
						decoded.push(hi * 16 + lo);
						i += 2;
					} else {
						decoded.push(b);
					}
				}
				const name = strictUtf8(Buffer.from(decoded));
				const parent = path.dirname(path.join(root, p));
				const joined = path.isAbsolute(name) ? name : `${parent}/${name}`;
				let local: string;
				try {
					local = fs.realpathSync(joined);
				} catch {
					throw new Error(`broken link ${target} in ${p}`);
				}
				const rel = path.relative(fs.realpathSync(root), local);
				expect(rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)).toBe(false);
				expect(fs.statSync(local).isFile()).toBe(true);
			}
		}
	}

	it("should_retain_identity_when_verified_file_alias_replaces_original_reference", () => {
		const dir = collection();
		const out = dir.join("output");
		const main = fixture("moodle/ial-course.html");
		const detail = fixture("moodle/ial-presentations.html");
		dir.write(
			"Přednášky/Prezentace k přednáškám/activity.html",
			rep(rep(detail, '<div class="foldertree">', '<div class="ignored">'), "mod_folder/content/0/", "mod_folder/intro/"),
		);
		expect(importMoodle(dir.path, out).status).toBe(0);
		const before = load(path.join(out, "IAL.toml"));
		dir.write("Přednášky/Prezentace k přednáškám/activity.html", detail);
		expect(importMoodle(dir.path, out).status).toBe(0);
		dir.write("course.html", rep(main, "mod_folder/intro/", "mod_folder/content/0/"));
		expect(importMoodle(dir.path, out).status).toBe(0);
		const after = load(path.join(out, "IAL.toml"));
		const ids = (d: TomlDocument): string[] => aot(d.root, "items").map((t) => must(t.str("id")));
		expect(ids(after)).toEqual(ids(before));
		expect(aot(after.root, "items").length).toBe(4);
	});

	it("should_refuse_conflicting_existing_alias_work_without_losing_progress", () => {
		const dir = collection();
		const out = dir.join("output");
		for (const n of ["01_2026_Uvod_a_slozitost.pdf", "02_2026_ADT_seznamy.pdf", "03_2026_Zasobnik_fronta.pdf"]) {
			fs.rmSync(dir.join(`Přednášky/Prezentace k přednáškám/${n}`));
		}
		expect(importMoodle(dir.path, out).status).toBe(0);
		dir.write("Přednášky/Prezentace k přednáškám/01_2026_Uvod_a_slozitost.pdf", "source");
		const before = snapshot(out);
		const r = importMoodle(dir.path, out);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("multiple existing");
		expect(snapshot(out)).toEqual(before);
	});

	it("should_preserve_annotated_destination_when_saved_source_disappears", () => {
		const dir = collection();
		const out = dir.join("output");
		expect(importMoodle(dir.path, out).status).toBe(0);
		const rel = "Přednášky/Prezentace k přednáškám/01_2026_Uvod_a_slozitost.pdf";
		fs.rmSync(dir.join(rel));
		fs.writeFileSync(path.join(out, rel), "my annotations");
		const before = snapshot(out);
		expect(importMoodle(dir.path, out).status).toBe(0);
		expect(snapshot(out)).toEqual(before);
	});

	it("invalid_should_reject_missing_or_wrong_type_imported_section_path", () => {
		for (const replacement of ["", "path = 12"]) {
			const dir = collection();
			const out = dir.join("output");
			expect(importMoodle(dir.path, out).status).toBe(0);
			const p = path.join(out, "IAL.toml");
			fs.writeFileSync(p, rep(readText(p), 'path = "Přednášky"', replacement));
			const before = snapshot(out);
			const r = importMoodle(dir.path, out);
			expect(r.status).not.toBe(0);
			expect(r.stderr).not.toContain("panicked");
			expect(snapshot(out)).toEqual(before);
		}
	});

	it("should_keep_activity_artifact_when_only_transport_query_changes", () => {
		const dir = collection();
		const out = dir.join("output");
		expect(importMoodle(dir.path, out).status).toBe(0);
		const first = load(path.join(out, "IAL.toml"));
		dir.write("course.html", rep(fixture("moodle/ial-course.html"), "folder/view.php?id=712821", "folder/view.php?forceview=1&amp;id=712821"));
		expect(importMoodle(dir.path, out).status).toBe(0);
		const after = load(path.join(out, "IAL.toml"));
		const noteIds = (d: TomlDocument): string[] =>
			aot(d.root, "artifacts")
				.filter((t) => must(t.str("owner_source_id")).endsWith(":cm:712821") && must(t.str("source_url")).includes("view.php"))
				.map((t) => must(t.str("id")));
		expect(noteIds(after)).toEqual(noteIds(first));
	});

	it("happy_should_register_destination_only_downloads_without_rewriting_them", () => {
		const dir = collection();
		const out = dir.join("output");
		for (const n of ["01_2026_Uvod_a_slozitost.pdf", "02_2026_ADT_seznamy.pdf", "03_2026_Zasobnik_fronta.pdf"]) {
			const rel = `Přednášky/Prezentace k přednáškám/${n}`;
			const destination = path.join(out, rel);
			fs.mkdirSync(path.dirname(destination), { recursive: true });
			fs.renameSync(dir.join(rel), destination);
		}
		const original = snapshot(out);
		const result = importMoodle(dir.path, out);
		expect(result.status, result.stderr).toBe(0);
		for (const [p, bytes] of original) expect(fs.readFileSync(path.join(out, p))).toEqual(bytes);
		const doc = load(path.join(out, "IAL.toml"));
		expect(aot(doc.root, "items").length).toBe(4);
		validateLinks(out);
		const before = snapshot(out);
		expect(importMoodle(dir.path, out).status).toBe(0);
		expect(snapshot(out)).toEqual(before);
	});

	// Rust #[ignore = "requires read-only local IAL collection; imports only a temporary copy"]
	it.skip("acceptance_should_import_copied_real_ial", async () => {
		const original = "/home/msd/uni/3sem/Algoritmy(IAL_26-27Z)";
		const before = snapshot(original);
		const dir = new FixtureDir();
		for (const [p, bytes] of before) dir.write(p, bytes);
		const mainCaptures = [...before.keys()].filter((p) => !p.includes("/") && p.endsWith(".html"));
		expect(mainCaptures.length, "expected one root course capture").toBe(1);
		const html = dir.join(must(mainCaptures[0]));
		const report = await importSaved(html, dir.path, null);
		expect(report.work_items, JSON.stringify(report.diagnostics)).toBe(4);
		const note = readText(dir.join(must(report.root_note)));
		expect(note).toContain("12. Grafové algoritmy");
		expect(note).toContain("c206-ext.c");
		expect(note).toContain("STUDIS");
		const doc = load(dir.join("IAL.toml"));
		expect(aot(doc.root, "sections").length).toBe(5);
		expect(fs.readFileSync(dir.join("IAL.md"))).toEqual(Buffer.from(""));
		expect(doc.toString()).not.toContain("Opora");
		validateLinks(dir.path);
		const first = snapshot(dir.path);
		await importSaved(html, dir.path, null);
		expect(snapshot(dir.path)).toEqual(first);
		expect(snapshot(original)).toEqual(before);
		console.log(`IAL preview: ${dir.join(must(report.root_note))}`);
		console.log(`Manifest: ${report.manifest}`);
		// Rust keeps this explicitly requested acceptance copy (mem::forget) for visual review; FixtureDir
		// removes it after the test, which is the only difference.
	});
});
