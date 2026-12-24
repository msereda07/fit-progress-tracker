import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Backend } from "../src/backend";
import type { Item, ListItemsResult } from "../src/contract";
import {
	actualSizeViewport,
	boundsOf,
	buildGraphLayout,
	buildMultiSubjectGraphLayout,
	fitViewport,
	isEdgeInRect,
	isNodeInRect,
	matchesFilter,
	nodeRadius,
	type GraphNode,
	NODE_TYPE_INFO,
	NODE_TYPES,
	type NodeType,
	nodeShape,
	nodeType,
	notePath,
	sectionTarget,
	targetLine,
	toVaultPath,
	truncateLabel,
	viewportWorldRect,
	withPageEstimates,
	zoomAt,
} from "../src/views/graph-layout";
import { FPT_BIN } from "./support";

const BIN = FPT_BIN;
const SEMESTER = "2026-2027/winter";

describe("graph layout on a real list-items snapshot", () => {
	let root: string;
	let snapshot: ListItemsResult;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "fit-tracker-graph-"));
		const backend = new Backend({ binary: BIN, root, timeoutMs: 20_000 });
		await backend.createSubject(SEMESTER, "IAL", "Algorithms");
		const lectures = (await backend.addSection(SEMESTER, "IAL", "Lectures")).id;
		const homework = (await backend.addSection(SEMESTER, "IAL", "Homework")).id;
		await backend.addSection(SEMESTER, "IAL", "Empty");

		const lists = await backend.addItem(SEMESTER, "IAL", lectures, "note", "Lists");
		const trees = await backend.addItem(SEMESTER, "IAL", lectures, "note", "Trees");
		await backend.addItem(SEMESTER, "IAL", lectures, "note", "Self study");
		const first = await backend.addItem(SEMESTER, "IAL", homework, "task", "Homework 1");
		const parent = await backend.addItem(SEMESTER, "IAL", homework, "task", "Homework 2");

		const ref = (section: string, item: string) => ({ semester: SEMESTER, subject: "IAL", section, item });
		await backend.rate(ref(lectures, lists.id), 7);
		await backend.rate(ref(lectures, trees.id), 3);
		await backend.setDone(ref(lectures, trees.id), true);
		await backend.rate(ref(homework, first.id), 10);
		await backend.addSubtask(ref(homework, parent.id), "Part A", 4);
		await backend.addSubtask(ref(homework, parent.id), "Part B", 6);
		await backend.setDone(ref(homework, "2.1"), true);

		snapshot = await backend.listItems(SEMESTER, "IAL");
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("has one node per course, section and item, wired in source order", () => {
		const layout = buildGraphLayout(snapshot);
		const byKind = (kind: string) => layout.nodes.filter((n) => n.kind === kind);
		expect(byKind("course")).toHaveLength(1);
		expect(byKind("section").map((n) => n.title)).toEqual(["Lectures", "Homework", "Empty"]);
		expect(byKind("item").map((n) => n.title)).toEqual(snapshot.items.map((i) => i.title));
		expect(byKind("item")).toHaveLength(5);

		const label = (id: string) => layout.nodes.find((n) => n.id === id)?.title;
		expect(layout.edges.map((e) => [label(e.from), label(e.to)])).toEqual([
			["IAL Algorithms", "Lectures"],
			["Lectures", "Lists"],
			["Lectures", "Trees"],
			["Lectures", "Self study"],
			["IAL Algorithms", "Homework"],
			["Homework", "Homework 1"],
			["Homework", "Homework 2"],
			["IAL Algorithms", "Empty"],
		]);
		expect(new Set(layout.nodes.map((n) => n.id)).size).toBe(layout.nodes.length);
		for (const edge of layout.edges) {
			expect(layout.nodes.some((n) => n.id === edge.from)).toBe(true);
			expect(layout.nodes.some((n) => n.id === edge.to)).toBe(true);
		}
	});

	it("sizes nodes by rating: rating 7 -> radius 24, unrated -> radius 12 and dashed", () => {
		const layout = buildGraphLayout(snapshot);
		const node = (title: string) => layout.nodes.find((n) => n.title === title)!;
		expect(node("Lists")).toMatchObject({ rating: 7, r: 24, dashed: false, tone: "todo" });
		expect(node("Trees")).toMatchObject({ rating: 3, r: 16, tone: "done" });
		expect(node("Homework 1")).toMatchObject({ rating: 10, r: 30 });
		expect(node("Self study")).toMatchObject({ rating: null, r: 12, dashed: true, tone: "unrated" });
		// A parent follows the mean of its rated subtasks: (4 + 6) / 2 = 5 -> 20.
		expect(node("Homework 2")).toMatchObject({ rating: 5, r: 20, dashed: false });
		expect(nodeRadius(1)).toBe(12);
		expect(nodeRadius(10)).toBe(30);
		expect(nodeRadius(null)).toBe(12);
	});

	it("is deterministic and free of overlapping items", () => {
		const a = buildGraphLayout(snapshot);
		const b = buildGraphLayout(JSON.parse(JSON.stringify(snapshot)) as ListItemsResult);
		expect(b).toEqual(a);
		const items = a.nodes.filter((n) => n.kind === "item");
		for (const [i, p] of items.entries()) {
			for (const q of items.slice(i + 1)) {
				expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(p.r + q.r);
			}
		}
		const course = a.nodes[0];
		expect([course.x, course.y]).toEqual([0, 0]);
	});

	it("keeps item addresses for selection and places attachments beside their item", () => {
		const withAttachments: ListItemsResult = JSON.parse(JSON.stringify(snapshot));
		withAttachments.items[0].attachments = [
			{ id: "att-1", path: "Lectures/a.pdf", source_url: null, status: "local", diagnostic: null, pending_reviews: 0 },
			{ id: "att-2", path: null, source_url: "https://example.test/b", status: "failed", diagnostic: null, pending_reviews: 0 },
		];
		const layout = buildGraphLayout(withAttachments);
		const attachments = layout.nodes.filter((n) => n.kind === "attachment");
		expect(attachments.map((n) => n.title)).toEqual(["Lectures/a.pdf", "https://example.test/b"]);
		const owner = layout.nodes.find((n) => n.id === attachments[0].parent)!;
		expect(owner.title).toBe("Lists");
		expect(owner.address).toBe(snapshot.items[0].address);
		expect(layout.edges.filter((e) => e.from === owner.id)).toHaveLength(2);
		// Positions of non-attachment nodes do not move when attachments exist.
		const plain = buildGraphLayout(snapshot).nodes.filter((n) => n.kind !== "attachment");
		expect(layout.nodes.filter((n) => n.kind !== "attachment").map((n) => [n.id, n.x, n.y])).toEqual(
			plain.map((n) => [n.id, n.x, n.y]),
		);
	});

	it("filters item nodes by completion state and rating", () => {
		const layout = buildGraphLayout(snapshot);
		const titles = (filter: Parameters<typeof matchesFilter>[1]) =>
			layout.nodes.filter((n) => n.kind === "item" && matchesFilter(n, filter)).map((n) => n.title);
		expect(titles("all")).toHaveLength(5);
		expect(titles("done")).toEqual(["Trees"]);
		expect(titles("unrated")).toEqual(["Self study"]);
		expect(titles("working")).toEqual(["Homework 2"]);
		expect(titles("todo")).toEqual(["Lists", "Self study", "Homework 1"]);
		expect(layout.nodes.filter((n) => n.kind === "section").every((n) => matchesFilter(n, "done"))).toBe(true);
	});

	it("fits the whole graph into the canvas", () => {
		const layout = buildGraphLayout(snapshot);
		const viewport = fitViewport(layout.bounds, 808, 490);
		const { bounds } = layout;
		expect(bounds).toEqual(boundsOf(layout.nodes));
		expect(bounds.minX * viewport.scale + viewport.tx).toBeGreaterThanOrEqual(0);
		expect(bounds.maxX * viewport.scale + viewport.tx).toBeLessThanOrEqual(808);
		expect(bounds.minY * viewport.scale + viewport.ty).toBeGreaterThanOrEqual(0);
		expect(bounds.maxY * viewport.scale + viewport.ty).toBeLessThanOrEqual(490);
	});
});

describe("graph layout edge cases and viewport", () => {
	const empty: ListItemsResult = {
		subject: { code: "IAL", title: "Algorithms", manifest: "/x/IAL.toml", folder: "/x/IAL" },
		sections: [],
		items: [],
		untracked: [],
		progress: { rated_items: 0, unrated_items: 0, completed_weight: 0, total_weight: 0, percent: null, bar: "" },
	};

	it("hangs resolved pages off the section they were found in and opens hub, finding note or page", () => {
		const item = (id: string, section: string, path: string, url: string): Item => ({
			id, address: id, number: "1", section, kind: "note", title: id, path, status: "TRACKED", rating: null, done: false,
			state: "not done", progress: null, source_url: url, attachments: [], subtasks: [],
		});
		const web = "https://www.fit.vut.cz/study/course/ISS/public/";
		const deep = "https://www.fit.vut.cz/study/course/ISS/public/opora/";
		const data: ListItemsResult = {
			...empty,
			sections: [
				{ id: "s1", title: "Info", path: "Info", source_url: "https://moodle.vut.cz/course/section.php?id=1", hub_path: "Info/Info.md" },
				{ id: "p1", title: "ISS web", path: "Info/ISS web", source_url: web, parent: "s1", found_in: "IAL.md", found_anchor: "cm-5" },
				{ id: "p2", title: "opora", path: "Info/ISS web/opora", source_url: deep, parent: "p1" },
				{ id: "manual", title: "Mine", path: null, source_url: null },
			],
			items: [item("pg1", "p1", "Info/ISS web/index.md", web), item("pg2", "p2", "Info/ISS web/opora/index.md", deep)],
		};
		const layout = buildGraphLayout(data);
		const edges = layout.edges.filter((e) => e.to.startsWith("section:")).map((e) => `${e.from}>${e.to}`);
		expect(edges).toEqual(["course:IAL>section:s1", "section:s1>section:p1", "section:p1>section:p2", "course:IAL>section:manual"]);
		const byId = new Map(layout.nodes.map((n) => [n.id, n]));
		const open = (id: string, double: boolean) => sectionTarget(byId.get(`section:${id}`) as GraphNode, byId, double);
		expect(open("s1", false)).toEqual({ path: "Info/Info.md", anchor: null, url: null });
		expect(open("p1", false)).toEqual({ path: "IAL.md", anchor: "cm-5", url: web });
		expect(open("p1", true)).toEqual({ path: "Info/ISS web/index.md", anchor: null, url: web });
		// No recorded finding note: the parent page has no hub either, so the page itself.
		expect(open("p2", false)).toEqual({ path: "Info/ISS web/opora/index.md", anchor: null, url: deep });
		expect(open("manual", false)).toBeNull();
		expect(sectionTarget(byId.get("item:pg1") as GraphNode, byId, false)).toBeNull();

		const note = `# IAL\n\n<a id="cm-4"></a>\n\n### [Other](x)\n\n<a id="cm-5"></a>\n\n### [ISS web](${web})\n`;
		expect(targetLine(note, { path: "IAL.md", anchor: "cm-5", url: web })).toBe(6);
		expect(targetLine(note, { path: "IAL.md", anchor: "cm-9", url: web })).toBe(8);
		expect(targetLine(note, { path: "IAL.md", anchor: null, url: null })).toBeNull();
	});

	it("classifies items, attachments and unfetched links into the 6 Obsidian-icon types", () => {
		expect(
			[
				["Lectures/slides.pdf", null],
				["a/notes.DOCX", null],
				["a/l1.pptx", null],
				["a/run.ipynb", null],
				["a/proj.zip", null],
				["a/main.c", null],
				["a/data.csv", null],
				["a/fig.png", null],
				["a/clip.mp4", null],
				["Info/Info.md", "https://moodle.vut.cz/course/section.php?id=1"],
				["Fit/index.md", "https://www.fit.vut.cz/study/course/ISS/public/"],
				["Yt/index.md", "https://www.youtube.com/watch?v=x"],
				[null, null],
			].map(([p, u]) => nodeType(p, u)),
		).toEqual([
			"doc", "doc", "doc", "code", "code", "code", "doc", "img", "video",
			"web", "web", "video", "doc",
		]);
		expect(nodeType(null, "https://example.org/x", "link")).toBe("link");
		expect(["web", "doc", "img", "code", "video", "link"].map((t) => nodeShape(t as NodeType))).toEqual([
			"circle", "square", "square", "square", "square", "diamond",
		]);
		for (const type of NODE_TYPES) {
			expect(NODE_TYPE_INFO[type].label).not.toBe("");
			expect(NODE_TYPE_INFO[type].icon).not.toBe("");
		}

		const item: Item = {
			id: "w", address: "w", number: "1", section: "s", kind: "note", title: "Week 1", path: "Week/Week.md", status: "TRACKED",
			rating: null, done: false, state: "not done", progress: null, source_url: null,
			attachments: [{ id: "a1", path: "Week/slides.pdf", source_url: null, status: "local", diagnostic: null, pending_reviews: 0 }],
			subtasks: [],
		};
		const data: ListItemsResult = { ...empty, sections: [{ id: "s", title: "Week", path: "Week", source_url: null }], items: [item] };
		const link = (url: string, origin = "web") => ({ url, label: url.split("/").at(-1) ?? url, kind: "page", origin, status: null, diagnostic: null });
		const layout = buildGraphLayout(data, [
			{ path: "Week/Week.md", title: "Week 1", links: [link("https://example.org/book"), link("https://example.org/x.pdf"), link("https://moodle.vut.cz/mod/page/view.php?id=9", "moodle")] },
			{ path: "IAL.md", title: "IAL", links: [link("https://example.org/book"), link("https://www.youtube.com/watch?v=y")] },
		]);
		const externals = layout.nodes.filter((n) => n.kind === "external").map((n) => [n.url, n.type, n.parent, n.dashed, n.gray, n.tone]);
		expect(externals).toEqual([
			["https://example.org/book", "web", "item:w", true, true, "gray"],
			["https://example.org/x.pdf", "doc", "item:w", true, true, "gray"],
			["https://www.youtube.com/watch?v=y", "video", "course:IAL", true, true, "gray"],
		]);
		// A link two notes share is one node with an edge from each.
		expect(layout.edges.filter((e) => e.to === "external:https://example.org/book").map((e) => e.from)).toEqual(["item:w", "course:IAL"]);
		expect(layout.nodes.find((n) => n.kind === "item")?.type).toBe("doc");
		expect(layout.nodes.find((n) => n.kind === "attachment")?.type).toBe("doc");
		expect(buildGraphLayout(data, [])).toEqual(buildGraphLayout(data));
	});

	it("attaches the files outside all folders of a shared list to the subject", () => {
		const file = (id: string, section: string, path: string): Item => ({
			id, address: id, number: id, section, kind: "file", title: id, path, status: "TRACKED",
			rating: null, done: false, state: "not done", progress: null, source_url: null, attachments: [], subtasks: [],
		});
		const data: ListItemsResult = {
			...empty,
			sections: [{ id: "n", title: "5_notes", path: null, source_url: null }, { id: "general", title: "General", path: null, source_url: null }],
			items: [file("a", "n", "5_notes/a.pdf"), file("b", "general", "b.pdf")],
		};
		const parents = (d: ListItemsResult): (string | null)[][] => buildGraphLayout(d).nodes.slice(1).map((n) => [n.id, n.parent]);
		expect(parents({ ...data, shared: { deleted: [] } as never })).toEqual([["section:n", "course:IAL"], ["item:a", "section:n"], ["item:b", "course:IAL"]]);
		expect(parents(data)).toContainEqual(["item:b", "section:general"]);
	});

	it("renders direct crawl hierarchy and gray manifest [[links]] including chained parent links", () => {
		const rootItem: Item = {
			id: "crawl-1", address: "crawl-1", number: "1", section: "crawled", kind: "note", title: "Start Page",
			path: "pages/start.md", status: "TRACKED", rating: null, done: false, state: "not done", progress: null,
			source_url: "https://moodle.vut.cz/start", node_type: "web", parent: null,
			attachments: [], subtasks: [],
		};
		const childItem: Item = {
			id: "crawl-2", address: "crawl-2", number: "2", section: "crawled", kind: "note", title: "Slides",
			path: "files/slides.pdf", status: "TRACKED", rating: 6, done: false, state: "not done", progress: null,
			source_url: "https://moodle.vut.cz/slides.pdf", node_type: "doc", parent: "crawl-1",
			attachments: [], subtasks: [],
		};
		const data: ListItemsResult = {
			...empty,
			sections: [{ id: "crawled", title: "Crawled", path: ".", source_url: "https://moodle.vut.cz/start" }],
			items: [rootItem, childItem],
			links: [
				{ id: "link-1", url: "https://ext.example/video.mp4", title: "Lecture video", type: "video", parent: "crawl-1", reason: "url_whitelist" },
				{ id: "link-2", url: "https://moodle.vut.cz/removed-page", title: "Removed Page", type: "link", parent: "crawl-1", reason: "removed" },
				{ id: "link-3", url: "https://moodle.vut.cz/removed-child.pdf", title: "Removed Child", type: "link", parent: "link-2", reason: "removed" },
			],
		};
		const layout = buildGraphLayout(data);
		expect(layout.nodes.filter((n) => n.kind === "section")).toHaveLength(0);
		const edges = layout.edges.map((e) => `${e.from}>${e.to}`);
		expect(edges).toContain("course:IAL>item:crawl-1");
		expect(edges).toContain("item:crawl-1>item:crawl-2");
		expect(edges).toContain("item:crawl-1>link:link-1");
		expect(edges).toContain("item:crawl-1>link:link-2");
		expect(edges).toContain("link:link-2>link:link-3");

		const grayVideo = layout.nodes.find((n) => n.id === "link:link-1");
		expect(grayVideo).toMatchObject({
			kind: "external",
			tone: "gray",
			gray: true,
			dashed: true,
			type: "video",
			linkId: "link-1",
			parentItemId: "crawl-1",
			reason: "url_whitelist",
		});
		const removedChild = layout.nodes.find((n) => n.id === "link:link-3");
		expect(removedChild).toMatchObject({
			kind: "external",
			tone: "gray",
			gray: true,
			type: "link",
			parent: "link:link-2",
			parentItemId: "link-2",
			reason: "removed",
		});
	});

	it("renders only the course hub for an empty subject", () => {
		const layout = buildGraphLayout(empty);
		expect(layout.nodes.map((n) => n.kind)).toEqual(["course"]);
		expect(layout.edges).toEqual([]);
	});

	it("zooms around a fixed point and clamps", () => {
		const start = { scale: 1, tx: 10, ty: 20 };
		const zoomed = zoomAt(start, 2, 100, 100);
		expect(zoomed.scale).toBe(2);
		// The graph point under (100, 100) stays under (100, 100).
		expect((100 - zoomed.tx) / zoomed.scale).toBeCloseTo((100 - start.tx) / start.scale);
		expect((100 - zoomed.ty) / zoomed.scale).toBeCloseTo((100 - start.ty) / start.scale);
		expect(zoomAt(start, 100, 0, 0).scale).toBe(4);
		expect(zoomAt(start, 0.001, 0, 0).scale).toBe(0.08);
		expect(actualSizeViewport(800, 400)).toEqual({ scale: 1, tx: 400, ty: 200 });
	});

	it("renders crawled HTML page-section hubs under their owning page and resolves double-click anchor targets", () => {
		const pageUrl = "https://course.test/index.html";
		const data: ListItemsResult = {
			...empty,
			sections: [
				{ id: "crawl-section-1", title: "Course", path: "Course", source_url: pageUrl },
				{
					id: "page-section-1",
					title: "Lectures",
					path: "Lectures",
					source_url: pageUrl,
					parent: "crawl-section-1",
					parent_item: "item-root",
					found_in: "Course Home.md",
					found_anchor: "sec-lectures",
				},
			],
			items: [
				{
					id: "item-root",
					address: "item-root",
					number: "1",
					section: "crawl-section-1",
					kind: "note",
					title: "Course Home",
					path: "Course Home.md",
					status: "TRACKED",
					rating: null,
					done: false,
					state: "not done",
					progress: null,
					source_url: pageUrl,
					node_type: "web",
					attachments: [],
					subtasks: [],
				},
				{
					id: "item-lec1",
					address: "item-lec1",
					number: "1",
					section: "page-section-1",
					kind: "file",
					title: "Lecture 1",
					path: "Lectures/lec1.pdf",
					status: "TRACKED",
					rating: 5,
					done: false,
					state: "not done",
					progress: null,
					source_url: "https://course.test/lec1.pdf",
					node_type: "doc",
					attachments: [],
					subtasks: [],
				},
			],
			links: [
				{
					id: "link-1",
					url: "https://course.test/lec2.pdf",
					title: "Lecture 2",
					parent: "page-section-1",
					type: "doc",
					reason: "out_of_range",
				},
			],
		};

		const layout = buildGraphLayout(data);
		const byId = new Map(layout.nodes.map((n) => [n.id, n]));
		const secNode = byId.get("section:page-section-1")!;
		const rootNode = byId.get("item:item-root")!;
		const lec1Node = byId.get("item:item-lec1")!;
		const lec2Link = byId.get("link:link-1")!;

		expect(secNode).toBeDefined();
		expect(secNode.kind).toBe("section");
		expect(secNode.parent).toBe(rootNode.id);
		expect(lec1Node.parent).toBe(secNode.id);
		expect(lec2Link.parent).toBe(secNode.id);

		// Double-click target points straight to `<a id="sec-lectures"></a>` inside `Course Home.md`.
		const target = sectionTarget(secNode, byId, true);
		expect(target).toEqual({ path: "Course Home.md", anchor: "sec-lectures", url: pageUrl });
		const md = `# Course Home\n\nIntro\n\n<a id="sec-lectures"></a>\n\n## Lectures\n`;
		expect(targetLine(md, target!)).toBe(4);
	});

	it("truncates labels and resolves note paths", () => {
		expect(truncateLabel("short")).toBe("short");
		expect(truncateLabel("A very long item title here")).toBe("A very long item …");
		expect(notePath("/vault/2026/IAL/", "Lectures/Lists.md")).toBe("/vault/2026/IAL/Lectures/Lists.md");
		expect(toVaultPath("/vault/2026/IAL/a.md", "/vault")).toBe("2026/IAL/a.md");
		expect(toVaultPath("/elsewhere/a.md", "/vault")).toBe("/elsewhere/a.md");
	});

	it("computes viewport world rects and culls off-screen nodes and edges accurately", () => {
		const rect = viewportWorldRect({ scale: 2, tx: 100, ty: 200 }, 400, 200, 20);
		// minX = (-20 - 100) / 2 = -60, maxX = (420 - 100) / 2 = 160
		// minY = (-20 - 200) / 2 = -110, maxY = (220 - 200) / 2 = 10
		expect(rect).toEqual({ minX: -60, minY: -110, maxX: 160, maxY: 10 });

		// Inside node
		expect(isNodeInRect({ x: 0, y: -50 }, 12, "item", rect)).toBe(true);
		// Far outside node
		expect(isNodeInRect({ x: 500, y: -50 }, 12, "item", rect)).toBe(false);
		// Unlabelled attachment just outside edge vs overlapping with sizeMultiplier
		expect(isNodeInRect({ x: 170, y: -50 }, 5, "attachment", rect, 1)).toBe(false);
		expect(isNodeInRect({ x: 170, y: -50 }, 5, "attachment", rect, 3)).toBe(true);

		// Edge completely inside
		expect(isEdgeInRect({ x: 0, y: -50 }, { x: 50, y: -50 }, rect)).toBe(true);
		// Edge with BOTH endpoints outside, crossing straight through rect (Liang-Barsky)
		expect(isEdgeInRect({ x: -200, y: -50 }, { x: 300, y: -50 }, rect)).toBe(true);
		// Diagonal edge whose AABB overlaps rect but line misses rect completely
		expect(isEdgeInRect({ x: -200, y: -200 }, { x: 200, y: -150 }, rect)).toBe(false);
		expect(isEdgeInRect({ x: -100, y: 100 }, { x: 300, y: 200 }, rect)).toBe(false);
	});

	it("builds a multi-subject grouped layout with namespaced IDs and subjectContext, also for a shared list", () => {
		const ial: ListItemsResult = {
			...empty,
			subject: { code: "IAL", title: "Algorithms", manifest: "/x/IAL/IAL.toml", folder: "/x/IAL" },
			sections: [{ id: "s1", title: "Lectures", path: "Lectures", source_url: null }],
			items: [],
		};
		const ios: ListItemsResult = {
			...empty,
			subject: { code: "IOS", title: "Operating Systems", manifest: "/x/IOS/IOS.toml", folder: "/x/IOS" },
			sections: [{ id: "s1", title: "Labs", path: "Labs", source_url: null }],
			items: [],
		};

		const multi = buildMultiSubjectGraphLayout([
			{ semester: SEMESTER, subject: "IAL", data: ial, links: [] },
			{ semester: SEMESTER, subject: "IOS", data: ios, links: [], color: 3 },
			// The shared list of IAL: the same code, and here the same section id.
			{ semester: SEMESTER, subject: "IAL/Nextcloud", data: { ...ial, subject: { ...ial.subject, title: "Shared materials", folder: "/x/IAL/Nextcloud" } } },
		]);

		expect(new Set(multi.nodes.map((n) => n.id)).size).toBe(multi.nodes.length);
		const ialCourse = multi.nodes.find((n) => n.subjectGroup === `subj:${SEMESTER}/IAL` && n.kind === "course")!;
		const iosCourse = multi.nodes.find((n) => n.subjectGroup === `subj:${SEMESTER}/IOS` && n.kind === "course")!;
		expect(ialCourse).toBeDefined();
		expect(iosCourse).toBeDefined();
		expect(ialCourse.subjectGroupLabel).toBe("IAL · Algorithms");
		expect(iosCourse.subjectGroupLabel).toBe("IOS · Operating Systems");
		expect(ialCourse.subjectContext).toEqual({ semester: SEMESTER, subject: "IAL", folder: "/x/IAL" });
		expect(iosCourse.subjectContext).toEqual({ semester: SEMESTER, subject: "IOS", folder: "/x/IOS" });
		const shared = multi.nodes.filter((n) => n.subjectGroup === `subj:${SEMESTER}/IAL/Nextcloud`);
		expect(shared.map((n) => n.kind)).toEqual(["course", "section"]);
		expect(shared[0]!.subjectGroupLabel).toBe("IAL · Shared materials");
		expect(shared[0]!.subjectContext).toEqual({ semester: SEMESTER, subject: "IAL/Nextcloud", folder: "/x/IAL/Nextcloud" });
		expect([ialCourse.subjectColor, iosCourse.subjectColor]).toEqual([undefined, 3]);
	});

	it("sizes an unrated document by its pages, and leaves it unrated", () => {
		const item = (id: string, rating: number | null, attachments: string[]): Item => ({
			id, address: id, number: "1", section: "s", kind: "note", title: id, path: `${id}.md`, status: "TRACKED", rating, done: false,
			state: "not done", progress: null, source_url: null, subtasks: [],
			attachments: attachments.map((path, k) => ({ id: `a${k}`, path, source_url: null, status: "local", diagnostic: null, pending_reviews: 0 })),
		});
		const layout = buildGraphLayout({
			...empty,
			sections: [{ id: "s", title: "S", path: null, source_url: null }],
			items: [item("open", null, ["slides.pdf", "slides.pdf"]), item("rated", 3, []), item("unknown", null, [])],
		});
		const find = (of: typeof layout, id: string) => of.nodes.find((n) => n.id === `item:${id}`)!;
		expect(find(layout, "open").files).toEqual(["open.md", "slides.pdf"]);

		const pages: Record<string, number> = { "open.md": 1, "slides.pdf": 49, "rated.md": 100 };
		const pagesOf = (node: GraphNode) => node.files!.reduce<number | null>((sum, f) => (f in pages ? (sum ?? 0) + pages[f]! : sum), null);
		const sized = withPageEstimates(layout, pagesOf);
		expect(find(sized, "open")).toMatchObject({ pages: 50, estimate: 5, r: nodeRadius(5), rating: null, dashed: true, tone: "unrated" });
		expect(matchesFilter(find(sized, "open"), "unrated")).toBe(true);
		expect(find(sized, "rated")).toMatchObject({ pages: 100, estimate: undefined, r: nodeRadius(3), rating: 3 });
		expect(find(sized, "unknown")).toBe(find(layout, "unknown"));
		expect(withPageEstimates(sized, pagesOf)).toBe(sized);
	});

	it("uses actual filenames for file items and replaces legacy crawl-file titles and generic file link labels", () => {
		const data: ListItemsResult = {
			...empty,
			sections: [{ id: "crawl-section-1", title: "IAL", path: ".", source_url: "https://moodle.vut.cz/course/view.php?id=1" }],
			items: [
				{
					id: "crawl-file-1",
					address: "crawl-file-1",
					number: "1",
					section: "crawl-section-1",
					kind: "file",
					title: "pdf",
					path: "Lectures/01_2026_Uvod.pdf",
					status: "TRACKED",
					rating: null,
					done: false,
					state: "not done",
					progress: null,
					source_url: "https://moodle.vut.cz/pluginfile.php/1/01_2026_Uvod.pdf",
					node_type: "doc",
					attachments: [],
					subtasks: [],
				},
				{
					id: "crawl-file-2",
					address: "crawl-file-2",
					number: "2",
					section: "crawl-section-1",
					kind: "file",
					title: "pdf (crawl-file-2)",
					path: "Lectures/02_2026_ADT_seznamy.pdf",
					status: "TRACKED",
					rating: null,
					done: false,
					state: "not done",
					progress: null,
					source_url: "https://moodle.vut.cz/pluginfile.php/1/02_2026_ADT_seznamy.pdf",
					node_type: "doc",
					attachments: [],
					subtasks: [],
				},
				{
					id: "crawl-file-3",
					address: "crawl-file-3",
					number: "3",
					section: "crawl-section-1",
					kind: "file",
					title: "03 2026 Zasobnik",
					path: "Lectures/03 2026 Zasobnik.pdf",
					status: "TRACKED",
					rating: null,
					done: false,
					state: "not done",
					progress: null,
					source_url: "https://moodle.vut.cz/pluginfile.php/1/03_2026_Zasobnik.pdf",
					node_type: "doc",
					attachments: [],
					subtasks: [],
				},
			],
			links: [
				{
					id: "link-1",
					url: "https://moodle.vut.cz/pluginfile.php/1/04_2026_Stromy.pdf",
					title: "pdf",
					type: "doc",
					parent: null,
					reason: "out_of_range",
				},
				{
					id: "link-2",
					url: "https://moodle.vut.cz/pluginfile.php/1/05_2026_Grafy.pdf",
					title: "pdf (crawl-file-5)",
					type: "link",
					parent: null,
					reason: "deleted",
				},
			],
		};

		const layout = buildGraphLayout(data);
		const itemTitles = layout.nodes.filter((n) => n.kind === "item").map((n) => n.title);
		expect(itemTitles).toEqual([
			"01_2026_Uvod.pdf",
			"02_2026_ADT_seznamy.pdf",
			"03 2026 Zasobnik",
		]);
		const extLabels = layout.nodes.filter((n) => n.kind === "external").map((n) => n.label);
		expect(extLabels).toEqual([
			truncateLabel("04_2026_Stromy.pdf"),
			truncateLabel("05_2026_Grafy.pdf"),
		]);
	});
});

