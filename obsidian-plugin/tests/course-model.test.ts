import { expect, it } from "vitest";
import type { CourseCheckResult, MoodleCourse } from "../src/contract";
import { changedCourseUrls, courseRows, isTermOpen, remoteChangeLabel, toggleTerm } from "../src/views/course-model";

const unchanged: CourseCheckResult = {
	status: "unchanged", changed: false, complete: true, pages: 2,
	new: { sections: [], items: [], files: [] }, retitled: [],
	removed: { sections: [], items: [], files: [] },
};

it("distinguishes unchecked and incomplete checks from unchanged material", () => {
	expect(remoteChangeLabel(undefined, true, false)).toBe("Not checked");
	expect(remoteChangeLabel({ ...unchanged, complete: false }, true, true)).toBe("Check incomplete");
	expect(remoteChangeLabel(unchanged, true, true)).toBe("None detected");
	expect(remoteChangeLabel(unchanged, false, false)).toBe("Not local yet");
});

it("selects only courses whose check detected a change", () => {
	const courses: MoodleCourse[] = ["one", "two", "three"].map((id) => ({
		url: `https://moodle.vut.cz/course/view.php?id=${id}`,
		course_id: id, code: "IAL", title: id, destination: null, manifest: null,
	}));
	const changed = { ...unchanged, changed: true, new: { sections: [], items: [], files: [{ id: "new" }] } };
	const checks = new Map([[courses[0].url, unchanged], [courses[1].url, changed]]);
	expect(changedCourseUrls(courses, checks)).toEqual([courses[1].url]);
	expect(remoteChangeLabel(changed, true, true)).toBe("1 new material");
});

it("opens only the first term by default and keeps the rest of the state when toggling", () => {
	const titles = ["2026/2027 winter", "2025/2026 summer", "2025/2026 winter"];
	expect(titles.map((t, i) => isTermOpen(null, t, i))).toEqual([true, false, false]);
	const closedFirst = toggleTerm(null, titles, titles[0]);
	expect([...closedFirst]).toEqual([]);
	const opened = toggleTerm(closedFirst, titles, titles[2]);
	expect(titles.map((t, i) => isTermOpen(opened, t, i))).toEqual([false, false, true]);
	expect(titles.map((t, i) => isTermOpen(toggleTerm(null, titles, titles[1]), t, i))).toEqual([true, true, false]);
});

it("counts selected and selectable courses per term", () => {
	const mk = (id: string, code: string | null) => ({
		url: `https://moodle.vut.cz/course/view.php?id=${id}`, course_id: id, code, title: id,
		destination: code ? `/w/${code}` : null, manifest: null,
	});
	const a = mk("1", "IAL"), b = mk("2", "ISS"), c = mk("3", null);
	const groups = courseRows(
		[{ title: "t1", courses: [a, b, c] }, { title: "t2", courses: [] }],
		new Map(), new Map(), false, new Set([a.url, c.url]), new Date(2026, 9, 9),
	);
	expect(groups.map((g) => [g.selectedCount, g.selectableCount])).toEqual([[1, 2], [0, 0]]);
});

it("marks courses without a code as not importable and keeps selection to importable ones", () => {
	const base = { course_id: "1", title: "Algoritmy", destination: "/w/IAL", manifest: "/w/IAL/IAL.toml" };
	const known = { ...base, url: "https://moodle.vut.cz/course/view.php?id=1", code: "IAL" };
	const unknown = { ...base, url: "https://moodle.vut.cz/course/view.php?id=2", code: null, destination: null, manifest: null };
	const [term] = courseRows(
		[{ title: "2026/2027 winter", courses: [known, unknown] }],
		new Map([["IAL", null]]),
		new Map(),
		false,
		new Set([known.url, unknown.url]),
		new Date(2026, 9, 9),
	);
	expect(term.rows.map((r) => [r.selectable, r.selected, r.localUpdate, r.change])).toEqual([
		[true, true, "Not recorded", "Not checked"],
		[false, false, "Never imported", "Code unknown"],
	]);
});
