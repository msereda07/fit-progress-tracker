import { describe, expect, it } from "vitest";
import { computeGroupZones, detectGraphGroups, isZoneInRect } from "../src/views/graph-groups";
import type { GraphEdge, GraphNode } from "../src/views/graph-layout";

function makeNode(overrides: Partial<GraphNode> & { id: string; kind: GraphNode["kind"]; title: string }): GraphNode {
	return {
		label: overrides.title,
		section: null,
		number: null,
		address: null,
		rating: null,
		state: null,
		path: null,
		parent: null,
		r: 12,
		x: 0,
		y: 0,
		tone: "todo",
		dashed: false,
		...overrides,
	};
}

describe("graph subject grouping & background zones", () => {
	it("groups nodes by explicit subjectGroup in multi-subject views with distinct palette slots", () => {
		const nodes: GraphNode[] = [
			makeNode({ id: "IAL::course:IAL", kind: "course", title: "IAL", subjectGroup: "IAL", subjectGroupLabel: "IAL · Algorithms" }),
			makeNode({ id: "IAL::item:1", kind: "item", title: "Lists", parent: "IAL::course:IAL", subjectGroup: "IAL", subjectGroupLabel: "IAL · Algorithms" }),
			makeNode({ id: "IOS::course:IOS", kind: "course", title: "IOS", subjectGroup: "IOS", subjectGroupLabel: "IOS · Operating Systems" }),
			makeNode({ id: "IOS::item:1", kind: "item", title: "Shell", parent: "IOS::course:IOS", subjectGroup: "IOS", subjectGroupLabel: "IOS · Operating Systems" }),
		];
		const edges: GraphEdge[] = [
			{ id: "e1", from: "IAL::course:IAL", to: "IAL::item:1" },
			{ id: "e2", from: "IOS::course:IOS", to: "IOS::item:1" },
		];

		const { groups, nodeGroup } = detectGraphGroups(nodes, edges);
		expect(groups.map((g) => g.id)).toEqual(["IAL", "IOS"]);
		expect(groups.map((g) => g.label)).toEqual(["IAL · Algorithms", "IOS · Operating Systems"]);
		expect(groups[0]!.colorIndex).not.toBe(groups[1]!.colorIndex);
		expect(nodeGroup.get("IAL::item:1")).toBe("IAL");
		expect(nodeGroup.get("IOS::item:1")).toBe("IOS");
	});

	it("detects distinct course subtrees inside a multi-course Moodle frontpage crawl", () => {
		const nodes: GraphNode[] = [
			makeNode({ id: "course:HOME", kind: "course", title: "HOME" }),
			makeNode({ id: "item:root", kind: "item", title: "FIT Moodle", parent: "course:HOME", url: "https://moodle.vut.cz/local/customfrontpage/index.php" }),
			makeNode({ id: "item:ial", kind: "item", title: "Algorithms (IAL)", parent: "item:root", url: "https://moodle.vut.cz/course/view.php?id=101" }),
			makeNode({ id: "item:ial-lec", kind: "item", title: "Lecture 1", parent: "item:ial", url: "https://moodle.vut.cz/mod/resource/view.php?id=1" }),
			makeNode({ id: "item:ios", kind: "item", title: "Operating Systems (IOS)", parent: "item:root", url: "https://moodle.vut.cz/course/view.php?id=202" }),
			makeNode({ id: "item:ios-lab", kind: "item", title: "Lab 1", parent: "item:ios", url: "https://moodle.vut.cz/mod/resource/view.php?id=2" }),
		];
		const edges: GraphEdge[] = [
			{ id: "e0", from: "course:HOME", to: "item:root" },
			{ id: "e1", from: "item:root", to: "item:ial" },
			{ id: "e2", from: "item:ial", to: "item:ial-lec" },
			{ id: "e3", from: "item:root", to: "item:ios" },
			{ id: "e4", from: "item:ios", to: "item:ios-lab" },
		];

		const { groups, nodeGroup } = detectGraphGroups(nodes, edges);
		expect(groups).toHaveLength(2);
		expect(groups[0]!.label).toContain("IAL");
		expect(groups[1]!.label).toContain("IOS");
		expect(nodeGroup.get("item:ial")).toBe(nodeGroup.get("item:ial-lec"));
		expect(nodeGroup.get("item:ios")).toBe(nodeGroup.get("item:ios-lab"));
		expect(nodeGroup.get("item:ial")).not.toBe(nodeGroup.get("item:ios"));
	});

	it("groups top-level sections/branches in a single-subject graph and falls back cleanly for 1-section subjects", () => {
		const multiSectionNodes: GraphNode[] = [
			makeNode({ id: "course:IAL", kind: "course", title: "IAL Algorithms" }),
			makeNode({ id: "section:s1", kind: "section", title: "Lectures", parent: "course:IAL" }),
			makeNode({ id: "item:1", kind: "item", title: "L1", parent: "section:s1" }),
			makeNode({ id: "section:s2", kind: "section", title: "Homework", parent: "course:IAL" }),
			makeNode({ id: "item:2", kind: "item", title: "HW1", parent: "section:s2" }),
		];
		const multiEdges: GraphEdge[] = [
			{ id: "e1", from: "course:IAL", to: "section:s1" },
			{ id: "e2", from: "section:s1", to: "item:1" },
			{ id: "e3", from: "course:IAL", to: "section:s2" },
			{ id: "e4", from: "section:s2", to: "item:2" },
		];
		const multi = detectGraphGroups(multiSectionNodes, multiEdges);
		expect(multi.groups.map((g) => g.label)).toEqual(["Lectures", "Homework"]);
		expect(multi.nodeGroup.get("item:1")).toBe("group:section:s1");
		expect(multi.nodeGroup.get("item:2")).toBe("group:section:s2");

		const singleNodes: GraphNode[] = [
			makeNode({ id: "course:IAL", kind: "course", title: "IAL Algorithms" }),
			makeNode({ id: "item:only", kind: "item", title: "Only note", parent: "course:IAL" }),
		];
		const single = detectGraphGroups(singleNodes, [{ id: "e1", from: "course:IAL", to: "item:only" }]);
		expect(single.groups).toHaveLength(1);
		expect(single.groups[0]!.label).toBe("IAL Algorithms");
	});

	it("computes smooth closed SVG zone hulls for 1-node and multi-node groups and culls off-screen zones", () => {
		const groups = [
			{ id: "g1", label: "IAL", colorIndex: 0, nodeIds: ["a"] },
			{ id: "g2", label: "IOS", colorIndex: 1, nodeIds: ["b", "c", "d"] },
		];
		const positions = new Map([
			["a", { x: 0, y: 0 }],
			["b", { x: 600, y: 100 }],
			["c", { x: 700, y: 120 }],
			["d", { x: 640, y: 210 }],
		]);
		const radii = new Map([
			["a", 16],
			["b", 14],
			["c", 14],
			["d", 14],
		]);

		const zones = computeGroupZones(groups, positions, radii, 1);
		expect(zones).toHaveLength(2);
		// Single-node zone uses a valid closed circle SVG path.
		expect(zones[0]!.path).toMatch(/^M.*A.*Z$/);
		// Multi-node zone uses a smooth closed quadratic-curve SVG path.
		expect(zones[1]!.path).toMatch(/^M.*Q.*Z$/);
		expect(zones[1]!.labelY).toBeLessThan(zones[1]!.minY);

		// Viewport around g1 includes g1 and culls g2.
		const rectNearG1 = { minX: -120, minY: -120, maxX: 120, maxY: 120 };
		expect(isZoneInRect(zones[0]!, rectNearG1)).toBe(true);
		expect(isZoneInRect(zones[1]!, rectNearG1)).toBe(false);
	});

	it("marks multi-subject assignments and keeps collapsed parent clusters as substantial branches", () => {
		const multiSubjectNodes: GraphNode[] = [
			makeNode({ id: "IAL::course:IAL", kind: "course", title: "IAL", subjectGroup: "IAL" }),
			makeNode({ id: "IOS::course:IOS", kind: "course", title: "IOS", subjectGroup: "IOS" }),
		];
		expect(detectGraphGroups(multiSubjectNodes, []).isMultiSubject).toBe(true);

		// Collapsed section hubs have no visible children but still represent substantial branches.
		const collapsedSingle: GraphNode[] = [
			makeNode({ id: "course:IAL", kind: "course", title: "IAL" }),
			makeNode({ id: "section:s1", kind: "section", title: "Lectures", parent: "course:IAL", collapsedCount: 8, r: 30 }),
			makeNode({ id: "section:s2", kind: "section", title: "Labs", parent: "course:IAL", collapsedCount: 5, r: 26 }),
		];
		const edges: GraphEdge[] = [
			{ id: "e1", from: "course:IAL", to: "section:s1" },
			{ id: "e2", from: "course:IAL", to: "section:s2" },
		];
		const assigned = detectGraphGroups(collapsedSingle, edges);
		expect(assigned.isMultiSubject).toBe(false);
		expect(assigned.groups.map((g) => g.label)).toEqual(["Lectures", "Labs"]);
	});

	it("computes valid enclosing zone hulls on large groups (> 100 nodes) with interior disk pruning", () => {
		const count = 140;
		const nodeIds: string[] = [];
		const positions = new Map<string, { x: number; y: number }>();
		const radii = new Map<string, number>();
		for (let i = 0; i < count; i++) {
			const id = `n${i}`;
			nodeIds.push(id);
			const angle = i * 2.399963229728653;
			const dist = Math.sqrt(i + 1) * 28;
			positions.set(id, { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist });
			radii.set(id, i % 17 === 0 ? 32 : 12);
		}
		const zones = computeGroupZones(
			[{ id: "big", label: "Big Subject", colorIndex: 0, nodeIds }],
			positions,
			radii,
			1,
		);
		expect(zones).toHaveLength(1);
		const zone = zones[0]!;
		expect(zone.path).toMatch(/^M.*Q.*Z$/);
		// Every single node's disk lies inside the computed zone bounding box.
		for (const id of nodeIds) {
			const p = positions.get(id)!;
			const r = radii.get(id)!;
			expect(p.x - r).toBeGreaterThanOrEqual(zone.minX);
			expect(p.x + r).toBeLessThanOrEqual(zone.maxX);
			expect(p.y - r).toBeGreaterThanOrEqual(zone.minY);
			expect(p.y + r).toBeLessThanOrEqual(zone.maxY);
		}
	});
});

