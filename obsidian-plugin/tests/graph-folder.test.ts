import { describe, expect, it } from "vitest";
import type { ListItemsResult } from "../src/contract";
import { nodesForFolder, normalizeFolderPath, resolveFolderTarget, type KnownSubjectFolder } from "../src/views/graph-folder";
import { buildGraphLayout } from "../src/views/graph-layout";

const progress = { rated_items: 0, unrated_items: 0, completed_weight: 0, total_weight: 0, percent: null, bar: "" };

const subjects: KnownSubjectFolder[] = [
	{ semester: "2026-2027/winter", subject: "IAL", vaultPath: "2026-2027/winter/IAL" },
	{ semester: "2026-2027/winter", subject: "IAL2", vaultPath: "2026-2027/winter/IAL2" },
	{ semester: "2026-2027/winter", subject: "IUS", vaultPath: "2026-2027/winter/IUS" },
];

describe("normalizeFolderPath & resolveFolderTarget", () => {
	it("normalizes slashes, trailing slashes, and dot", () => {
		expect(normalizeFolderPath("/2026-2027\\winter/IAL/")).toBe("2026-2027/winter/IAL");
		expect(normalizeFolderPath(".")).toBe("");
		expect(normalizeFolderPath("/")).toBe("");
	});

	it("finds a subject's shared materials by folder and leaves them out of the map of all subjects", () => {
		const shared = { semester: "2026-2027/winter", subject: "IAL/Nextcloud", vaultPath: "2026-2027/winter/IAL/Nextcloud" };
		expect(resolveFolderTarget("2026-2027/winter/IAL/Nextcloud/6_midterm", [...subjects, shared])).toMatchObject({
			kind: "section", subject: "IAL/Nextcloud", relativeFolder: "6_midterm",
		});
		expect(resolveFolderTarget("2026-2027/winter", [...subjects, shared])).toMatchObject({
			kind: "ancestor", subjects: [{ subject: "IAL2" }, { subject: "IAL" }, { subject: "IUS" }],
		});
	});

	it("resolves exact subject folders, section subfolders, ancestors, and outside folders without prefix collisions", () => {
		expect(resolveFolderTarget("2026-2027/winter/IAL", subjects)).toEqual({
			kind: "subject",
			semester: "2026-2027/winter",
			subject: "IAL",
			vaultPath: "2026-2027/winter/IAL",
			folderPath: "2026-2027/winter/IAL",
		});

		expect(resolveFolderTarget("2026-2027/winter/IAL2", subjects)).toMatchObject({
			kind: "subject",
			subject: "IAL2",
		});

		expect(resolveFolderTarget("2026-2027/winter/IAL/01-week-1", subjects)).toEqual({
			kind: "section",
			semester: "2026-2027/winter",
			subject: "IAL",
			vaultPath: "2026-2027/winter/IAL",
			relativeFolder: "01-week-1",
			folderPath: "2026-2027/winter/IAL/01-week-1",
		});

		expect(resolveFolderTarget("2026-2027/winter/IAL/crawl/moodle.vut.cz/mod", subjects)).toMatchObject({
			kind: "section",
			subject: "IAL",
			relativeFolder: "crawl/moodle.vut.cz/mod",
		});

		const sem = resolveFolderTarget("2026-2027/winter", subjects);
		expect(sem.kind).toBe("ancestor");
		if (sem.kind === "ancestor") {
			expect(sem.subjects.map((s) => s.subject)).toEqual(["IAL2", "IAL", "IUS"]);
		}

		expect(resolveFolderTarget("Personal/Notes", subjects)).toEqual({
			kind: "outside",
			folderPath: "Personal/Notes",
		});
	});
});

describe("nodesForFolder", () => {
	it("matches a section folder and its items, attachments, and gray links without pulling in sibling sections", () => {
		const data = {
			subject: { code: "IAL", title: "Algorithms", folder: "/vault/IAL", manifest: "/vault/IAL/IAL.toml" },
			sections: [
				{ id: "sec-1", title: "Week 1", path: "01-week-1", source_url: null },
				{ id: "sec-2", title: "Week 2", path: "02-week-2", source_url: null },
			],
			items: [
				{
					id: "item-1",
					section: "sec-1",
					number: "1",
					title: "Lecture 1",
					rating: 5,
					state: "not done",
					path: "01-week-1/lecture-1.md",
					address: "Lecture 1",
					source_url: "https://moodle.vut.cz/1",
					attachments: [{ id: "att-1", path: "01-week-1/slides.pdf", source_url: null, status: "local", diagnostic: null, pending_reviews: 0 }],
					subtasks: [],
					progress: null,
					kind: "note",
					status: "TRACKED",
					done: false,
				},
				{
					id: "item-2",
					section: "sec-2",
					number: "1",
					title: "Lecture 2",
					rating: 5,
					state: "done",
					path: "02-week-2/lecture-2.md",
					address: "Lecture 2",
					source_url: "https://moodle.vut.cz/2",
					attachments: [],
					subtasks: [],
					progress: null,
					kind: "note",
					status: "TRACKED",
					done: true,
				},
			],
			links: [
				{ id: "link-1", url: "https://example.org/extra", title: "Extra", parent: "item-1", type: "web", reason: "out_of_range" },
				{ id: "link-2", url: "https://example.org/other", title: "Other", parent: "item-2", type: "web", reason: "out_of_range" },
			],
			untracked: [],
			progress,
		} as unknown as ListItemsResult;

		const layout = buildGraphLayout(data);
		const week1 = nodesForFolder(layout, data, "01-week-1");
		const ids = new Set(week1.map((n) => n.id));
		expect(ids.has("section:sec-1")).toBe(true);
		expect(week1.some((n) => n.itemId === "item-1")).toBe(true);
		expect(week1.some((n) => n.kind === "attachment" && n.path === "01-week-1/slides.pdf")).toBe(true);
		expect(week1.some((n) => n.linkId === "link-1")).toBe(true);
		// Must not include Week 2 nodes or links.
		expect(ids.has("section:sec-2")).toBe(false);
		expect(week1.some((n) => n.itemId === "item-2")).toBe(false);
		expect(week1.some((n) => n.linkId === "link-2")).toBe(false);

		// Empty relative folder returns all nodes.
		expect(nodesForFolder(layout, data, "")).toHaveLength(layout.nodes.length);
	});

	it("matches deep nested subfolders inside a crawled hierarchy by item path plus direct gray links", () => {
		const data = {
			subject: { code: "IAL", title: "Algorithms", folder: "/vault/IAL", manifest: "/vault/IAL/IAL.toml" },
			sections: [{ id: "crawl-1", title: "Algorithms", path: "crawl", source_url: "https://moodle.vut.cz/course" }],
			items: [
				{
					id: "root",
					section: "crawl-1",
					number: "1",
					title: "Course",
					rating: null,
					state: "not done",
					path: "crawl/moodle.vut.cz/course.md",
					address: "Course",
					source_url: "https://moodle.vut.cz/course",
					parent: null,
					attachments: [],
					subtasks: [],
					progress: null,
					kind: "note",
					status: "TRACKED",
					done: false,
				},
				{
					id: "lab-a",
					section: "crawl-1",
					number: "2",
					title: "Lab A",
					rating: 7,
					state: "working",
					path: "crawl/moodle.vut.cz/labs/lab-a.md",
					address: "Lab A",
					source_url: "https://moodle.vut.cz/labs/a",
					parent: "root",
					attachments: [],
					subtasks: [],
					progress: null,
					kind: "note",
					status: "TRACKED",
					done: false,
				},
				{
					id: "lec-1",
					section: "crawl-1",
					number: "3",
					title: "Lec 1",
					rating: 4,
					state: "not done",
					path: "crawl/moodle.vut.cz/lectures/lec-1.md",
					address: "Lec 1",
					source_url: "https://moodle.vut.cz/lectures/1",
					parent: "root",
					attachments: [],
					subtasks: [],
					progress: null,
					kind: "note",
					status: "TRACKED",
					done: false,
				},
			],
			links: [
				{ id: "link-lab", url: "https://moodle.vut.cz/labs/ref.pdf", title: "Ref", parent: "lab-a", type: "doc", reason: "out_of_range" },
			],
			untracked: [],
			progress,
		} as unknown as ListItemsResult;

		const layout = buildGraphLayout(data);
		const labs = nodesForFolder(layout, data, "crawl/moodle.vut.cz/labs");
		expect(labs.some((n) => n.itemId === "lab-a")).toBe(true);
		expect(labs.some((n) => n.linkId === "link-lab")).toBe(true);
		expect(labs.some((n) => n.itemId === "lec-1")).toBe(false);
		expect(labs.some((n) => n.itemId === "root")).toBe(false);
	});

	it("matches both a page's child folder files and its sibling <Folder>.md note in tree layout", () => {
		const data = {
			subject: { code: "IAL", title: "Algorithms", folder: "/vault/IAL", manifest: "/vault/IAL/IAL.toml" },
			sections: [{ id: "crawl-section-1", title: "Algorithms", path: "Algorithms", source_url: "https://course.test/" }],
			items: [
				{
					id: "root",
					section: "crawl-section-1",
					number: "1",
					title: "Course Home",
					rating: null,
					state: "not done",
					path: "Course Home.md",
					address: "root",
					source_url: "https://course.test/",
					parent: null,
					attachments: [],
					subtasks: [],
					progress: null,
					kind: "note",
					status: "TRACKED",
					done: false,
				},
				{
					id: "week1",
					section: "crawl-section-1",
					number: "2",
					title: "Week 1",
					rating: null,
					state: "not done",
					path: "Week 1.md",
					address: "week1",
					source_url: "https://course.test/week1",
					parent: "root",
					attachments: [],
					subtasks: [],
					progress: null,
					kind: "note",
					status: "TRACKED",
					done: false,
				},
				{
					id: "slides",
					section: "crawl-section-1",
					number: "3",
					title: "Slides",
					rating: null,
					state: "not done",
					path: "Week 1/slides.pdf",
					address: "slides",
					source_url: "https://course.test/week1/slides.pdf",
					parent: "week1",
					attachments: [],
					subtasks: [],
					progress: null,
					kind: "file",
					status: "TRACKED",
					done: false,
				},
			],
			links: [],
			untracked: [],
			progress,
		} as unknown as ListItemsResult;

		const layout = buildGraphLayout(data);
		const matched = nodesForFolder(layout, data, "Week 1");
		expect(matched.some((n) => n.itemId === "week1")).toBe(true);
		expect(matched.some((n) => n.itemId === "slides")).toBe(true);
		expect(matched.some((n) => n.itemId === "root")).toBe(false);
	});
});
