import { describe, expect, it } from "vitest";
import type { ListItemsResult } from "../src/contract";
import {
	NODE_COLOR_PRESETS,
	RESET_COLOR_VALUE,
	affectedColorDescendantIds,
	contrastInk,
	countExplicitColorsInGraph,
	hasAnyColorEntryInGraph,
	inheritParentColorMap,
	nodeColorKey,
	normalizeHexColor,
	parseNodeColors,
	resetNodeColorMap,
	resolveNodeColors,
	resolveParentColor,
	setNodeColorMap,
} from "../src/views/graph-colors";
import { buildGraphLayout, buildMultiSubjectGraphLayout } from "../src/views/graph-layout";
import type { GraphNode } from "../src/views/graph-layout";

const progress = { rated_items: 0, unrated_items: 0, completed_weight: 0, total_weight: 0, percent: null, bar: "" };

function makeSubjectData(code: string): ListItemsResult {
	return {
		subject: { code, title: `${code} Course`, folder: `/vault/${code}`, manifest: `/vault/${code}/${code}.toml` },
		sections: [
			{ id: "s1", title: "Lectures", path: "Lectures", source_url: null },
			{ id: "s2", title: "Labs", path: "Labs", source_url: null },
		],
		items: [
			{
				id: "item-1",
				address: "item-1",
				number: "1",
				section: "s1",
				kind: "note",
				title: "Trees",
				path: "Lectures/Trees.md",
				status: "TRACKED",
				rating: 3,
				done: false,
				state: "not done",
				progress: null,
				source_url: "https://moodle.vut.cz/mod/page/view.php?id=1",
				node_type: "web",
				parent: null,
				attachments: [{ id: "att-1", path: "Lectures/slides.pdf", source_url: null, status: "TRACKED", diagnostic: null, pending_reviews: 0 }],
				subtasks: [],
			},
			{
				id: "item-2",
				address: "item-2",
				number: "2",
				section: "s1",
				kind: "note",
				title: "Heaps",
				path: "Lectures/Heaps.md",
				status: "TRACKED",
				rating: 5,
				done: true,
				state: "done",
				progress: null,
				source_url: null,
				node_type: "doc",
				parent: "item-1",
				attachments: [],
				subtasks: [],
			},
			{
				id: "item-3",
				address: "item-3",
				number: "3",
				section: "s2",
				kind: "note",
				title: "Lab 1",
				path: "Labs/Lab1.md",
				status: "TRACKED",
				rating: null,
				done: false,
				state: "not done",
				progress: null,
				source_url: null,
				node_type: "code",
				parent: null,
				attachments: [],
				subtasks: [],
			},
		],
		links: [
			{
				id: "link-1",
				url: "https://www.fit.vut.cz/study/course/IAL/",
				title: "Course web",
				type: "web",
				parent: "item-1",
				reason: "depth",
			},
		],
		untracked: [],
		progress,
	};
}

describe("hex validation, sanitization, and contrast ink", () => {
	it("normalizes short and full hex values and rejects invalid strings", () => {
		expect(normalizeHexColor("#4D82E8")).toBe("#4d82e8");
		expect(normalizeHexColor("  #f0A ")).toBe("#ff00aa");
		expect(normalizeHexColor("#12345")).toBeNull();
		expect(normalizeHexColor("red")).toBeNull();
		expect(normalizeHexColor("#4d82e8; color: red")).toBeNull();
		expect(normalizeHexColor(123)).toBeNull();
		expect(normalizeHexColor(null)).toBeNull();
	});

	it("sanitizes persisted nodeColors maps including explicit none reset entries", () => {
		expect(
			parseNodeColors({
				"2026/IAL::course": "#F0A",
				"2026/IAL::section:s1": "#4D82E8",
				"2026/IAL::item:1": " NONE ",
				bad: "rgb(1,2,3)",
				"": "#ffffff",
				num: 42,
			}),
		).toEqual({
			"2026/IAL::course": "#ff00aa",
			"2026/IAL::section:s1": "#4d82e8",
			"2026/IAL::item:1": RESET_COLOR_VALUE,
		});
		expect(parseNodeColors(null)).toEqual({});
		expect(parseNodeColors(["#ffffff"])).toEqual({});
	});

	it("picks dark ink on bright fills and light ink on dark fills", () => {
		expect(contrastInk("#ffffff")).toBe("#111111");
		expect(contrastInk("#e5c04a")).toBe("#111111");
		expect(contrastInk("#112233")).toBe("#ffffff");
		expect(contrastInk("#4d82e8")).toBe("#ffffff");
		expect(contrastInk("#e05252")).toBe("#ffffff");
		expect(NODE_COLOR_PRESETS.length).toBeGreaterThanOrEqual(8);
		for (const preset of NODE_COLOR_PRESETS) {
			expect(normalizeHexColor(preset.hex)).toBe(preset.hex);
		}
	});
});

describe("stable subject-scoped nodeColorKey", () => {
	it("produces identical keys in single-subject and multi-subject layouts without colliding across subjects", () => {
		const ctx = { semester: "2026-2027/winter", subject: "IAL" };
		const single = buildGraphLayout(makeSubjectData("IAL"));
		const multi = buildMultiSubjectGraphLayout([
			{ semester: "2026-2027/winter", subject: "IAL", data: makeSubjectData("IAL") },
			{ semester: "2026-2027/winter", subject: "IFJ", data: makeSubjectData("IFJ") },
		]);

		const singleKeys = new Set(single.nodes.map((n) => nodeColorKey(n, ctx)));
		const multiIalNodes = multi.nodes.filter((n) => n.subjectContext?.subject === "IAL");
		const multiIfjNodes = multi.nodes.filter((n) => n.subjectContext?.subject === "IFJ");
		const multiIalKeys = new Set(multiIalNodes.map((n) => nodeColorKey(n, null)));
		const multiIfjKeys = new Set(multiIfjNodes.map((n) => nodeColorKey(n, null)));

		expect(multiIalKeys).toEqual(singleKeys);
		// The name an attachment's color was saved under before node ids were made of item ids.
		expect(singleKeys).toContain("2026-2027/winter/IAL::attachment:attachment:item:s1:1:att-1");
		for (const key of multiIalKeys) {
			expect(multiIfjKeys.has(key)).toBe(false);
		}
	});
});

describe("resolveNodeColors, affected descendants, and node+children resets", () => {
	const ctx = { semester: "2026-2027/winter", subject: "IAL" };
	const layout = buildGraphLayout(makeSubjectData("IAL"));
	const byKind = (kind: GraphNode["kind"]) => layout.nodes.filter((n) => n.kind === kind);
	const course = byKind("course")[0]!;
	const s1 = layout.nodes.find((n) => n.id === "section:s1")!;
	const s2 = layout.nodes.find((n) => n.id === "section:s2")!;
	const item1 = layout.nodes.find((n) => n.itemId === "item-1")!;
	const item2 = layout.nodes.find((n) => n.itemId === "item-2")!;
	const item3 = layout.nodes.find((n) => n.itemId === "item-3")!;
	const link1 = layout.nodes.find((n) => n.kind === "external")!;
	const att1 = layout.nodes.find((n) => n.kind === "attachment")!;

	it("propagates a parent color to all uncolored children, grandchildren, links, and attachments", () => {
		const colors = setNodeColorMap(s1.id, "#4d82e8", layout.nodes, {}, ctx);
		const resolved = resolveNodeColors(layout.nodes, colors, ctx);

		expect(resolved.has(course.id)).toBe(false);
		expect(resolved.has(s2.id)).toBe(false);
		expect(resolved.has(item3.id)).toBe(false);

		expect(resolved.get(s1.id)).toMatchObject({ color: "#4d82e8", explicit: true, sourceNodeId: null });
		expect(resolved.get(item1.id)).toMatchObject({ color: "#4d82e8", explicit: false, sourceNodeId: s1.id, sourceLabel: "Lectures" });
		expect(resolved.get(item2.id)).toMatchObject({ color: "#4d82e8", explicit: false, sourceNodeId: s1.id, sourceLabel: "Lectures" });
		expect(resolved.get(link1.id)).toMatchObject({ color: "#4d82e8", explicit: false, sourceNodeId: s1.id });
		expect(resolved.get(att1.id)).toMatchObject({ color: "#4d82e8", explicit: false, sourceNodeId: s1.id });
		expect(affectedColorDescendantIds(s1.id, layout.nodes, colors, ctx).sort()).toEqual(
			[att1.id, item1.id, item2.id, link1.id].sort(),
		);
	});

	it("resets a colored parent and only the children it affected, leaving explicitly colored children untouched", () => {
		// item2 has its own Red; s1 is then colored Blue (affecting item1, link1, att1, NOT item2).
		let colors = setNodeColorMap(item2.id, "#e05252", layout.nodes, {}, ctx);
		colors = setNodeColorMap(s1.id, "#4d82e8", layout.nodes, colors, ctx);

		expect(affectedColorDescendantIds(s1.id, layout.nodes, colors, ctx).sort()).toEqual(
			[att1.id, item1.id, link1.id].sort(),
		);

		// Reset s1 -> s1, item1, link1, att1 become default, while item2 stays Red.
		colors = resetNodeColorMap(s1.id, layout.nodes, colors, ctx);
		const resolved = resolveNodeColors(layout.nodes, colors, ctx);
		expect(resolved.has(s1.id)).toBe(false);
		expect(resolved.has(item1.id)).toBe(false);
		expect(resolved.has(link1.id)).toBe(false);
		expect(resolved.has(att1.id)).toBe(false);
		expect(resolved.get(item2.id)).toMatchObject({ color: "#e05252", explicit: true });
	});

	it("resets a node with an inherited color (and its affected descendants) to default without affecting parent/siblings or own-colored children", () => {
		// Course is Blue -> s1, s2, item1, item3, link1, att1 inherit Blue; item2 has own Red.
		let colors = setNodeColorMap(item2.id, "#e05252", layout.nodes, {}, ctx);
		colors = setNodeColorMap(course.id, "#4d82e8", layout.nodes, colors, ctx);

		// s1 currently inherits Blue and passes it to item1, link1, att1 (not item2).
		expect(affectedColorDescendantIds(s1.id, layout.nodes, colors, ctx).sort()).toEqual(
			[att1.id, item1.id, link1.id].sort(),
		);

		// Resetting s1 resets s1 + item1 + link1 + att1 to default, keeping course, s2, item3 Blue and item2 Red!
		colors = resetNodeColorMap(s1.id, layout.nodes, colors, ctx);
		const resolved = resolveNodeColors(layout.nodes, colors, ctx);
		expect(colors[nodeColorKey(s1, ctx)]).toBe(RESET_COLOR_VALUE);
		expect(resolved.has(s1.id)).toBe(false);
		expect(resolved.has(item1.id)).toBe(false);
		expect(resolved.has(link1.id)).toBe(false);
		expect(resolved.has(att1.id)).toBe(false);
		expect(resolved.get(course.id)).toMatchObject({ color: "#4d82e8", explicit: true });
		expect(resolved.get(s2.id)).toMatchObject({ color: "#4d82e8", explicit: false });
		expect(resolved.get(item3.id)).toMatchObject({ color: "#4d82e8", explicit: false });
		expect(resolved.get(item2.id)).toMatchObject({ color: "#e05252", explicit: true });
		expect(resolveParentColor(s1.id, layout.nodes, colors, ctx)?.color.color).toBe("#4d82e8");

		// Inheriting parent color on s1 restores Blue to s1, item1, link1, att1 while keeping item2 Red.
		const reattached = inheritParentColorMap(s1.id, layout.nodes, colors, ctx);
		const reattachedResolved = resolveNodeColors(layout.nodes, reattached, ctx);
		expect(reattachedResolved.get(s1.id)).toMatchObject({ color: "#4d82e8", explicit: false });
		expect(reattachedResolved.get(item1.id)).toMatchObject({ color: "#4d82e8", explicit: false });
		expect(reattachedResolved.get(item2.id)).toMatchObject({ color: "#e05252", explicit: true });

		// Resetting course while s1 has "none" automatically prunes the redundant "none" on s1!
		const afterCourseReset = resetNodeColorMap(course.id, layout.nodes, colors, ctx);
		expect(nodeColorKey(s1, ctx) in afterCourseReset).toBe(false);
		expect(afterCourseReset).toEqual({ [nodeColorKey(item2, ctx)]: "#e05252" });
	});

	it("re-colors previously reset uncolored children when a new color is selected on their ancestor, while protecting explicitly colored subtrees", () => {
		// Course = Blue, item2 = Red, s1 reset to default ("none").
		let colors = setNodeColorMap(item2.id, "#e05252", layout.nodes, {}, ctx);
		colors = setNodeColorMap(course.id, "#4d82e8", layout.nodes, colors, ctx);
		colors = resetNodeColorMap(s1.id, layout.nodes, colors, ctx);
		expect(resolveNodeColors(layout.nodes, colors, ctx).has(s1.id)).toBe(false);

		// Now select Green on course: s1 & item1 currently have no color, so they adopt Green; item2 keeps Red!
		colors = setNodeColorMap(course.id, "#4caf6e", layout.nodes, colors, ctx);
		const resolved = resolveNodeColors(layout.nodes, colors, ctx);
		expect(resolved.get(s1.id)).toMatchObject({ color: "#4caf6e", explicit: false });
		expect(resolved.get(item1.id)).toMatchObject({ color: "#4caf6e", explicit: false });
		expect(resolved.get(link1.id)).toMatchObject({ color: "#4caf6e", explicit: false });
		expect(resolved.get(item2.id)).toMatchObject({ color: "#e05252", explicit: true });

		// If item1 has its own Orange and item2 underneath item1 is reset ("none"), changing course does NOT cross item1.
		let nested = setNodeColorMap(course.id, "#4d82e8", layout.nodes, {}, ctx);
		nested = setNodeColorMap(item1.id, "#e88b3a", layout.nodes, nested, ctx);
		nested = resetNodeColorMap(item2.id, layout.nodes, nested, ctx);
		nested = setNodeColorMap(course.id, "#4caf6e", layout.nodes, nested, ctx);
		const nestedResolved = resolveNodeColors(layout.nodes, nested, ctx);
		expect(nestedResolved.get(s1.id)?.color).toBe("#4caf6e");
		expect(nestedResolved.get(item1.id)?.color).toBe("#e88b3a");
		expect(nestedResolved.has(item2.id)).toBe(false);
	});

	it("counts explicit hex colors and detects any entries in the graph", () => {
		const colors = {
			[nodeColorKey(course, ctx)]: "#4d82e8",
			[nodeColorKey(s1, ctx)]: RESET_COLOR_VALUE,
			[nodeColorKey(item2, ctx)]: "#e05252",
			"2026-2027/winter/OTHER::course": "#4caf6e",
		};
		expect(countExplicitColorsInGraph(layout.nodes, colors, ctx)).toBe(2);
		expect(hasAnyColorEntryInGraph(layout.nodes, colors, ctx)).toBe(true);
		expect(hasAnyColorEntryInGraph(layout.nodes, { "2026-2027/winter/OTHER::course": "#4caf6e" }, ctx)).toBe(false);
	});

	it("terminates safely on cyclic parent references", () => {
		const cyclic: GraphNode[] = [
			{
				id: "a",
				kind: "item",
				title: "A",
				label: "A",
				section: "s1",
				number: null,
				address: "a",
				rating: null,
				state: null,
				path: null,
				parent: "b",
				r: 12,
				x: 0,
				y: 0,
				tone: "todo",
				dashed: false,
			},
			{
				id: "b",
				kind: "item",
				title: "B",
				label: "B",
				section: "s1",
				number: null,
				address: "b",
				rating: null,
				state: null,
				path: null,
				parent: "a",
				r: 12,
				x: 10,
				y: 0,
				tone: "todo",
				dashed: false,
			},
		];
		expect(resolveNodeColors(cyclic, { "2026-2027/winter/IAL::item:other": "#4d82e8" }, ctx).size).toBe(0);
		expect(affectedColorDescendantIds("a", cyclic, { "2026-2027/winter/IAL::item:a": "#4d82e8" }, ctx)).toEqual(["b"]);
		expect(resetNodeColorMap("a", cyclic, { "2026-2027/winter/IAL::item:a": "#4d82e8" }, ctx)).toEqual({});
	});
});
