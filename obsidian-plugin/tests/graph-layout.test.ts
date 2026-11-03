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
	fitViewport,
	matchesFilter,
	nodeRadius,
	type GraphNode,
	notePath,
	sectionTarget,
	targetLine,
	toVaultPath,
	truncateLabel,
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
		expect(sectionTarget(byId.get("item:p1:1") as GraphNode, byId, false)).toBeNull();

		const note = `# IAL\n\n<a id="cm-4"></a>\n\n### [Other](x)\n\n<a id="cm-5"></a>\n\n### [ISS web](${web})\n`;
		expect(targetLine(note, { path: "IAL.md", anchor: "cm-5", url: web })).toBe(6);
		expect(targetLine(note, { path: "IAL.md", anchor: "cm-9", url: web })).toBe(8);
		expect(targetLine(note, { path: "IAL.md", anchor: null, url: null })).toBeNull();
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
		expect(zoomAt(start, 100, 0, 0).scale).toBe(3);
		expect(zoomAt(start, 0.001, 0, 0).scale).toBe(0.1);
		expect(actualSizeViewport(800, 400)).toEqual({ scale: 1, tx: 400, ty: 200 });
	});

	it("truncates labels and resolves note paths", () => {
		expect(truncateLabel("short")).toBe("short");
		expect(truncateLabel("A very long item title here")).toBe("A very long item …");
		expect(notePath("/vault/2026/IAL/", "Lectures/Lists.md")).toBe("/vault/2026/IAL/Lectures/Lists.md");
		expect(toVaultPath("/vault/2026/IAL/a.md", "/vault")).toBe("2026/IAL/a.md");
		expect(toVaultPath("/elsewhere/a.md", "/vault")).toBe("/elsewhere/a.md");
	});
});
