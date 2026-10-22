// Port of tests/moodle_saved.rs: reading a saved Moodle collection.
import { describe, expect, it } from "vitest";
import { collection, fixture, snapshot } from "../../harness/src/index";
import { readSavedCourse } from "../src/import/moodle";

describe("moodle_saved", () => {
	it("course_should_retain_real_ids_and_five_sections", () => {
		const dir = collection();
		const before = snapshot(dir.path);
		const course = readSavedCourse(dir.join("course.html"), null);
		expect(course.code).toBe("IAL");
		expect(course.source.id).toBe("moodle:https://moodle.vut.cz:course:302503");
		expect(course.sections.map((s) => s.title)).toEqual(["Úvod", "Přednášky", "Domácí úlohy", "Náhradní projekty", "Organizace zkoušek"]);
		expect(course.sections[1]?.source.id.endsWith(":section:141188")).toBe(true);
		const activity = course.sections[1]?.activities[0];
		expect(activity?.inline_html).toContain("12. Grafové algoritmy");
		expect(activity?.detail_html).toContain("Asymptotická");
		expect(activity?.files.some((f) => f.source.url.includes("mod_folder/content/0/01_"))).toBe(true);
		expect(course.sections[1]?.activities.length).toBe(2);
		expect(snapshot(dir.path)).toEqual(before);
	});

	it("course_should_reject_login_and_conflicting_code", () => {
		const dir = collection();
		expect(() => readSavedCourse(dir.join("course.html"), "IFJ")).toThrow();
		dir.write("course.html", fixture("moodle/login.html"));
		const before = snapshot(dir.path);
		expect(() => readSavedCourse(dir.join("course.html"), "IAL")).toThrow();
		expect(snapshot(dir.path)).toEqual(before);
	});

	it("capture_should_reject_missing_contradicted_and_unknown_context", () => {
		for (const [from, to, code] of [
			["course-302503", "", "missing-course-context"],
			["course-302503", "course-999", "foreign-course"],
			["cmid-712821", "cmid-999999", "unknown-module"],
		] as const) {
			const dir = collection();
			dir.write("Přednášky/Prezentace k přednáškám/activity.html", fixture("moodle/ial-presentations.html").replaceAll(from, to));
			const course = readSavedCourse(dir.join("course.html"), null);
			expect(
				course.diagnostics.some((d) => d.code === code),
				JSON.stringify(course.diagnostics),
			).toBe(true);
			expect(course.sections[1]?.activities[0]?.detail_html).toBeNull();
		}
	});

	it("capture_should_reject_ambiguous_copies", () => {
		const dir = collection();
		dir.write("duplicate.html", fixture("moodle/ial-presentations.html"));
		const course = readSavedCourse(dir.join("course.html"), null);
		expect(course.diagnostics.some((d) => d.code === "ambiguous-capture")).toBe(true);
		expect(course.sections[1]?.activities[0]?.detail_html).toBeNull();
	});
});
