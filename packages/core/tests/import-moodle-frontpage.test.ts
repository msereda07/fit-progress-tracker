// Port of tests/moodle_frontpage.rs (2 tests, same names).

import { expect, it } from "vitest";
import { readFrontpage } from "../src/import/moodle";
import { fixture } from "./import-golden-support";

const BASE = "https://moodle.vut.cz/local/customfrontpage/index.php";

it("should_parse_scoped_terms_and_digit_codes", () => {
	const terms = readFrontpage(fixture("frontpage.html"), BASE);
	expect(terms.some((t) => t.title === "Zimní semestr 2026/2027")).toBe(true);
	const courses = terms.flatMap((t) => t.courses);
	expect(courses.some((c) => c.url === "https://moodle.vut.cz/course/view.php?id=302519" && c.code === "IFJ")).toBe(true);
	expect(courses.some((c) => c.code === "0A9")).toBe(true);
});

it("should_ignore_navigation_deduplicate_cards_and_leave_missing_code_uninvented", () => {
	const html =
		"<a href='https://moodle.vut.cz/course/view.php?id=99'>nav</a><div id='customfrontpage'><a aria-controls='collapse-term'><h4>Term</h4></a><div class='collapse' id='collapse-term'><div class='course-card'><div class='course-title'><a href='/course/view.php?id=1'>Unknown title</a><a href='/course/view.php?id=1'>duplicate</a><a href='https://evil.example/course/view.php?id=2'>foreign</a></div></div></div></div>";
	const terms = readFrontpage(html, BASE);
	expect(terms.length).toBe(1);
	expect(terms[0]?.courses.length).toBe(1);
	expect(terms[0]?.courses[0]?.code).toBeNull();
	expect(terms[0]?.courses[0]?.url).toBe("https://moodle.vut.cz/course/view.php?id=1");
	expect(() => readFrontpage(fixture("login.html"), BASE)).toThrow();
});
