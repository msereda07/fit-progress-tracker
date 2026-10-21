// Port of tests/moodle_live_dom.rs (7 tests, same names).

import { expect, it } from "vitest";
import type { Course } from "../src/import/model";
import { applyActivityHtml, applySectionHtml, readCourseHtml } from "../src/import/moodle";
import { lastSegment } from "../src/shared/text";
import { fixture } from "./import-golden-support";

const URL = "https://moodle.vut.cz/course/view.php?id=302503";
const errorOf = (f: () => unknown): string => {
	try {
		f();
	} catch (e) {
		return (e as Error).message;
	}
	throw new Error("expected an error");
};

it("should_bind_live_root_and_activity_to_explicit_source", () => {
	const html = fixture("ial-course.html").replaceAll('<a href="https://moodle.vut.cz/course/view.php?id=302503">Kurz</a>', "");
	const c = readCourseHtml(html, URL, null);
	expect(c.input_dir).toBeNull();
	const url = "https://moodle.vut.cz/mod/folder/view.php?id=712821";
	const detail = fixture("ial-presentations.html");
	for (const [from, to, code] of [
		["course-302503", "course-999", "foreign-course"],
		["course-302503", "", "missing-course-context"],
		["cmid-712821", "cmid-712826", "module-id-mismatch"],
		["page-mod-folder-view", "page-mod-page-view", "invalid-activity-type"],
	] as const) {
		expect(errorOf(() => applyActivityHtml(c, url, detail.replaceAll(from, to)))).toBe(code);
		expect(c.sections[1]?.activities[0]?.detail_html).toBeNull();
	}
	applyActivityHtml(c, url, detail);
	expect(c.sections[1]?.activities[0]?.detail_html).toContain("Asymptotická");
	expect(c.sections[1]?.activities[0]?.capture).toBeNull();
	expect(() => readCourseHtml(html, URL.replaceAll("302503", "999"), null)).toThrow();
	expect(() => readCourseHtml(html.replaceAll("folder/view.php?id=712821", "folder/view.php?id=999"), URL, null)).toThrow();
});

it("should_extract_summary_media_and_reconcile_observed_module_ownership", () => {
	const html = fixture("ial-course.html").replaceAll(
		"<p>Rozdělení studentů do místností.</p>",
		"<p><a href='https://files.example/intro.pdf'>manual</a><a download href='https://files.example/no-extension'>data</a><video src='https://files.example/lecture.webm'></video><object data='https://files.example/document.pdf'></object><a href='https://moodle.vut.cz/pluginfile.php/1372005/mod_folder/intro/01_2026_Uvod_a_slozitost.pdf'>lecture alias</a></p>",
	);
	const c = readCourseHtml(html, URL, null);
	const refs = [...c.direct_files.values()].flat();
	expect(refs.length).toBe(4);
	expect(refs.every((f) => f.owner_id === c.source.id)).toBe(true);
	expect(refs.every((f) => !f.source.url.includes("01_"))).toBe(true);
});

/** Wraps the "Samostudium" folder in a Moodle 4.5 subsection (delegated section). */
function withSubsection(html: string): string {
	const wrapped = html
		.replaceAll(
			'<li class="activity modtype_folder" data-id="712822">',
			'<li class="activity subsection modtype_subsection" data-id="700001"><div data-activityname="Soubory"><div class="activity-altcontent"><ul><li class="section delegated-section" data-for="section" data-id="150001" data-sectionname="Soubory"><ul><li class="activity modtype_folder" data-id="712822">',
		)
		.replaceAll("doplňující materiály.</p></div></div></li>", "doplňující materiály.</p></div></div></li></ul></li></ul></div></div></li>");
	expect(wrapped, "fixture no longer contains the Samostudium folder").not.toBe(html);
	return wrapped;
}

it("should_read_subsection_activities_into_their_own_section", () => {
	const c = readCourseHtml(withSubsection(fixture("ial-course.html")), URL, null);
	const ids = (course: Course, title: string) => {
		const s = course.sections.find((x) => x.title === title);
		if (s === undefined) throw new Error(`missing section ${title}`);
		return s.activities.map((a) => lastSegment(a.source.id));
	};
	expect(ids(c, "Přednášky")).toEqual(["712821"]);
	expect(ids(c, "Soubory")).toEqual(["712822"]);
	expect(c.sections.flatMap((s) => s.activities).every((a) => !a.source.id.endsWith(":cm:700001"))).toBe(true);
	// The parent section's own page also nests the subsection; its children are not unknown modules.
	const section =
		"<html><body class='course-302503'><div class='course-content'><div data-for='section' data-id='141188'><ul><li class='activity modtype_folder' data-id='712821'><div class='activityname'><a href='https://moodle.vut.cz/mod/folder/view.php?id=712821'>P</a></div></li><li class='activity modtype_subsection' data-id='700001'><div data-for='section' data-id='150001'><ul><li class='activity modtype_folder' data-id='712822'><div class='activityname'><a href='https://moodle.vut.cz/mod/folder/view.php?id=712822'>S</a></div></li></ul></div></li></ul></div></div></body></html>";
	applySectionHtml(c, "https://moodle.vut.cz/course/section.php?id=141188", section);
	expect(ids(c, "Přednášky")).toEqual(["712821"]);
});

it("should_merge_only_known_selected_course_section", () => {
	const c = readCourseHtml(fixture("ial-course.html"), URL, null);
	applySectionHtml(c, "https://moodle.vut.cz/course/section.php?id=141188", fixture("ial-section.html"));
	expect(c.sections[1]?.activities.length).toBe(2);
	expect(() => applySectionHtml(c, "https://moodle.vut.cz/course/section.php?id=999", fixture("ial-section.html"))).toThrow();
});

it("should_not_mutate_section_when_response_contains_unknown_module", () => {
	const c = readCourseHtml(fixture("ial-course.html"), URL, null);
	const before = c.sections[1]?.summary_html;
	const bad =
		"<html><body class='course-302503'><div class='course-content'><div data-for='section' data-id='141188'><div class='summarytext'>unaccepted changes</div><ul><li class='activity' data-id='999'></li></ul></div></div></body></html>";
	expect(() => applySectionHtml(c, "https://moodle.vut.cz/course/section.php?id=141188", bad)).toThrow();
	expect(c.sections[1]?.summary_html).toBe(before);
});

it("should_keep_assignment_student_status_out_of_educational_detail", () => {
	const html = fixture("ial-course.html")
		.replaceAll('modtype_folder" data-id="712826', 'modtype_assign" data-id="712826')
		.replaceAll("folder/view.php?id=712826", "assign/view.php?id=712826");
	const c = readCourseHtml(html, URL, null);
	const detail = fixture("ial-assignment.html")
		.replaceAll("page-mod-folder-view", "page-mod-assign-view")
		.replaceAll(
			"<p>Do hlavičkových souborů nezasahujte!</p>",
			"<table class='submissionstatustable'><tr><td>private grade/account data</td></tr></table>",
		);
	applyActivityHtml(c, "https://moodle.vut.cz/mod/assign/view.php?id=712826", detail);
	const got = c.sections[2]?.activities[1]?.detail_html ?? "";
	expect(got).toContain("STUDIS");
	expect(got).not.toContain("private grade");
});

it("should_reject_useful_kind_with_interactive_endpoint_and_section_href_mismatch", () => {
	const root = fixture("ial-course.html");
	expect(() => readCourseHtml(root.replaceAll("folder/view.php?id=712821", "forum/view.php?id=712821"), URL, null)).toThrow();
	const c = readCourseHtml(root, URL, null);
	const before = c.sections[1]?.activities[0]?.inline_html;
	const count = c.sections[1]?.activities[0]?.files.length;
	const html =
		"<html><body class='course-302503'><div class='course-content'><div data-for='section' data-id='141188'><ul><li class='activity modtype_folder' data-id='712821'><div class='activityname'><a href='/mod/folder/view.php?id=999'>wrong source</a></div><div class='activity-altcontent'><a href='/pluginfile.php/999/foreign.pdf'>wrong file</a></div></li></ul></div></div></body></html>";
	expect(() => applySectionHtml(c, "https://moodle.vut.cz/course/section.php?id=141188", html)).toThrow();
	expect(c.sections[1]?.activities[0]?.inline_html).toBe(before);
	expect(c.sections[1]?.activities[0]?.files.length).toBe(count);
});
