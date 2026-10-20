import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { collection, envelope, FixtureDir, runCli, snapshot } from "../src/index";

const SEM = "2026-2027/winter";
const NOTE = "Domácí úlohy/Zadání_1_domácí_úlohy/index.md";
const ITEM = "moodle-cm-712826";
const ACTIVITY = "Domácí úlohy/Zadání_1_domácí_úlohy/activity.html";

function json(root: FixtureDir, args: readonly string[]): any {
	const value = envelope(runCli(["--root", root.path, "--json", ...args]));
	expect(value.ok, JSON.stringify(value)).toBe(true);
	return value;
}

function importSubject(root: FixtureDir, input: FixtureDir): string {
	reimport(root, input);
	return root.join("2026-2027/winter/IAL-Algoritmy");
}

/** Runs a saved import and returns the reported root note. */
function reimport(root: FixtureDir, input: FixtureDir): any {
	const destination = root.join("2026-2027/winter/IAL-Algoritmy");
	return json(root, ["import-moodle", "--html", input.join("course.html"), "--destination", destination]).result.root_note;
}

function study(root: FixtureDir, command: string, extra: readonly string[]): any {
	return json(root, [command, "--semester", SEM, "--subject", "IAL", ...extra]);
}

function project(root: FixtureDir): any {
	return study(root, "project-notes", []);
}

/** Imported subject with the assignment note rated 4 and projected once. */
function projected(): { input: FixtureDir; root: FixtureDir; subject: string; body: string } {
	const input = collection();
	const root = new FixtureDir();
	const subject = importSubject(root, input);
	const body = fs.readFileSync(path.join(subject, NOTE), "utf8");
	study(root, "rate", ["--item", ITEM, "--rating", "4"]);
	const result = project(root).result;
	expect(result.written).toEqual(["IAL.md", NOTE]);
	return { input, root, subject, body };
}

function manifest(subject: string): string {
	return fs.readFileSync(path.join(subject, "IAL.toml"), "utf8");
}

describe("note_projection", () => {
	it("should_project_study_state_into_frontmatter_and_keep_body", () => {
		const { root, subject, body } = projected();
		expect(fs.readFileSync(path.join(subject, NOTE), "utf8")).toBe(
			`---\nfpt_id: ${ITEM}\nfpt_subject: IAL\nfpt_kind: item\nfpt_rating: 4\nfpt_rated: true\nfpt_done: false\nfpt_state: not done\n---\n${body}`,
		);
		let course = fs.readFileSync(path.join(subject, "IAL.md"), "utf8");
		expect(course.startsWith("---\nfpt_subject: IAL\nfpt_kind: course\nfpt_progress: 0\n---\n# "), course).toBe(true);

		study(root, "done", ["--item", ITEM, "--set", "true"]);
		const result = project(root).result;
		expect(result.written).toEqual(["IAL.md", NOTE]);
		const note = fs.readFileSync(path.join(subject, NOTE), "utf8");
		expect(note.includes("\nfpt_done: true\nfpt_state: done\n---\n"), note).toBe(true);
		expect(note.endsWith(body)).toBe(true);
		course = fs.readFileSync(path.join(subject, "IAL.md"), "utf8");
		expect(course.includes("\nfpt_progress: 100\n"), course).toBe(true);
	});

	it("should_write_nothing_on_second_projection", () => {
		const { root, subject } = projected();
		const before = snapshot(subject);
		const result = project(root).result;
		expect(result.written).toEqual([]);
		expect(result.unchanged).toBe(2);
		expect(result.skipped).toEqual([]);
		expect(snapshot(subject)).toEqual(before);
	});

	it("should_keep_user_frontmatter_and_body_edits_when_reprojecting", () => {
		const { root, subject } = projected();
		const file = path.join(subject, NOTE);
		const edited =
			fs
				.readFileSync(file, "utf8")
				.replace("---\n", "---\ntags:\n  - exam\n")
				.replaceAll("fpt_state: not done", "fpt_state: bogus") + "\nMy own notes.\n";
		fs.writeFileSync(file, edited);
		const result = project(root).result;
		expect(result.written).toEqual([NOTE]);
		expect(fs.readFileSync(file, "utf8")).toBe(edited.replaceAll("fpt_state: bogus", "fpt_state: not done"));
	});

	it("should_not_treat_projection_as_local_edit_on_reimport", () => {
		const { input, root, subject } = projected();
		const projectedNote = fs.readFileSync(path.join(subject, NOTE));
		const before = manifest(subject);
		expect(reimport(root, input)).toBe("IAL.md");
		expect(manifest(subject)).toBe(before);
		expect(fs.readFileSync(path.join(subject, NOTE)).equals(projectedNote)).toBe(true);

		// Upstream change: a projection-only local copy yields an update, not a conflict.
		const activity = input.join(ACTIVITY);
		const html = fs.readFileSync(activity, "utf8");
		fs.writeFileSync(activity, html.replaceAll("nezasahujte!", "vůbec nezasahujte!"));
		reimport(root, input);
		const after = manifest(subject);
		expect(after.includes('reason = "upstream-content-changed"'), after).toBe(true);
		expect(after.includes('kind = "conflict"'), after).toBe(false);
		expect(fs.readFileSync(path.join(subject, NOTE)).equals(projectedNote)).toBe(true);
	});

	it("should_still_report_conflict_for_body_edit_after_projection", () => {
		const { input, root, subject } = projected();
		const file = path.join(subject, NOTE);
		fs.writeFileSync(file, `${fs.readFileSync(file, "utf8")}\nMy own notes.\n`);
		const activity = input.join(ACTIVITY);
		const html = fs.readFileSync(activity, "utf8");
		fs.writeFileSync(activity, html.replaceAll("nezasahujte!", "vůbec nezasahujte!"));
		importSubject(root, input);
		const after = manifest(subject);
		expect(after.includes('kind = "conflict"'), after).toBe(true);
	});

	it("should_skip_malformed_frontmatter_with_warning", () => {
		const input = collection();
		const root = new FixtureDir();
		const subject = importSubject(root, input);
		const file = path.join(subject, NOTE);
		const malformed = `---\ntitle: open\n${fs.readFileSync(file, "utf8")}`;
		fs.writeFileSync(file, malformed);
		const result = project(root);
		const skipped = result.result.skipped;
		expect(skipped.length, JSON.stringify(result)).toBe(1);
		expect(skipped[0].path).toBe(NOTE);
		expect(skipped[0].reason.startsWith("malformed-frontmatter"), JSON.stringify(result)).toBe(true);
		expect(result.result.written).toEqual(["IAL.md"]);
		expect(
			result.warnings.some((w: any) => w.code === "projection-skipped" && w.source_id === NOTE),
			JSON.stringify(result),
		).toBe(true);
		expect(fs.readFileSync(file, "utf8")).toBe(malformed);
	});
});
