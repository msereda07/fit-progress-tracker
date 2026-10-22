// Port of tests/moodle_live_publish.rs: publishing a course with live (or failed) source materials.
import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { collection, fixture, FixtureDir, readText, snapshot } from "../../harness/src/index";
import { applyActivityHtml, readCourseHtml, readSavedCourse } from "../src/import/moodle";
import { type MaterialResult, publishCourse, SAVED } from "../src/import/saved";
import { LiveError } from "../src/net/errors";
import { sortedKeys } from "../src/shared/text";
import { load } from "../src/storage/manifest";
import type { Table } from "../src/toml/document";

const COURSE = "https://moodle.vut.cz/course/view.php?id=302503";

describe("moodle_live_publish", () => {
	it("should_preserve_shared_saved_publication_on_identical_repeat", async () => {
		const dir = collection();
		const c = readSavedCourse(dir.join("course.html"), null);
		const out = dir.join("output");
		expect((await publishCourse(c, out, SAVED)).work_items).toBe(4);
		const before = snapshot(out);
		await publishCourse(c, out, SAVED);
		expect(snapshot(out)).toEqual(before);
	});

	it("should_publish_failed_live_sources_without_guessing_existing_file_names", async () => {
		const dir = new FixtureDir();
		const html = fixture("moodle/ial-course.html").replaceAll(
			"<p>Rozdělení studentů do místností.</p>",
			"<a href='https://files.example/manual.pdf'>manual</a>",
		);
		const c = readCourseHtml(html, COURSE, null);
		dir.write("manual.pdf", "unrelated user material");
		const refs = [...sortedKeys(c.direct_files).flatMap((k) => c.direct_files.get(k) ?? []), ...c.sections.flatMap((s) => s.activities.flatMap((a) => a.files))];
		const materials: MaterialResult[] = refs.map((f) => ({ reference: structuredClone(f), staged: new LiveError("file", "fixture-failed") }));
		const report = await publishCourse(c, dir.path, { kind: "live", results: materials });
		const md = readText(dir.join(report.root_note as string));
		expect(md).toContain("https://files.example/manual.pdf");
		expect(fs.readFileSync(dir.join("manual.pdf"), "utf8")).toBe("unrelated user material");
		expect(report.diagnostics.length).not.toBe(0);
		const { doc } = load(dir.join("IAL.toml"));
		expect(
			(doc.root.aot("artifacts") as Table[]).some(
				(t) => t.str("source_url") === "https://files.example/manual.pdf" && t.str("status") === "failed" && t.str("diagnostic") === "file: fixture-failed",
			),
		).toBe(true);
		expect(report.diagnostics.some((d) => d.code === "fixture-failed" && d.message.endsWith("file: fixture-failed"))).toBe(true);
	});

	it("should_reject_materials_not_observed_in_selected_course_before_writes", async () => {
		const dir = new FixtureDir();
		const c = readCourseHtml(fixture("moodle/ial-course.html"), COURSE, null);
		const reference = structuredClone(c.sections[1]?.activities[0]?.files[0]);
		if (reference === undefined) throw new Error("fixture has no file");
		reference.owner_id = "other-course";
		await expect(
			publishCourse(c, dir.join("output"), { kind: "live", results: [{ reference, staged: new LiveError("file", "failed") }] }),
		).rejects.toThrow();
		expect(fs.existsSync(dir.join("output"))).toBe(false);
	});

	it("should_keep_existing_activity_note_link_when_new_detail_is_unavailable", async () => {
		const dir = new FixtureDir();
		const c = readCourseHtml(fixture("moodle/ial-course.html"), COURSE, null);
		applyActivityHtml(c, "https://moodle.vut.cz/mod/folder/view.php?id=712826", fixture("moodle/ial-assignment.html"));
		let report = await publishCourse(c, dir.path, { kind: "live", results: [] });
		const first = readText(dir.join(report.root_note as string));
		expect(first).toContain("index.md");
		(c.sections[2]?.activities[1] as { detail_html: string | null }).detail_html = null;
		report = await publishCourse(c, dir.path, { kind: "live", results: [] });
		const root = readText(dir.join(report.root_note as string));
		expect(root, root).toContain("index.md");
	});
});
