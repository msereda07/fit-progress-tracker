import { describe, expect, it } from "vitest";
import {
	CLUSTER_SOFT_CAP_RADIUS,
	ancestorIds,
	chooseLodMaxDepth,
	collapseGraph,
	collapsedParentRadius,
} from "../src/views/graph-collapse";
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

describe("hierarchical parent collapsing (LOD)", () => {
	it("scales collapsed parent radius proportionally to absorbed children with a smooth soft cap", () => {
		expect(collapsedParentRadius(16, [])).toBe(16);
		const small = collapsedParentRadius(16, [12, 12]);
		const medium = collapsedParentRadius(16, Array(10).fill(12));
		const large = collapsedParentRadius(16, Array(60).fill(12));
		const huge = collapsedParentRadius(16, Array(400).fill(12));

		expect(small).toBeGreaterThan(16);
		expect(medium).toBeGreaterThan(small);
		expect(large).toBeGreaterThan(medium);
		expect(huge).toBeGreaterThan(large);
		// Huge groups stay gracefully tapered rather than exploding linearly.
		expect(huge).toBeGreaterThan(CLUSTER_SOFT_CAP_RADIUS);
		expect(huge).toBeLessThan(CLUSTER_SOFT_CAP_RADIUS + 80);
	});

	it("replaces groups of >= 2 descendants with proportionally larger parents and preserves single-child parents", () => {
		const nodes: GraphNode[] = [
			makeNode({ id: "course:IAL", kind: "course", title: "IAL", r: 22 }),
			makeNode({ id: "section:s1", kind: "section", title: "Lectures", parent: "course:IAL", r: 16 }),
			makeNode({ id: "item:1", kind: "item", title: "L1", parent: "section:s1", r: 12 }),
			makeNode({ id: "item:2", kind: "item", title: "L2", parent: "section:s1", r: 12 }),
			makeNode({ id: "item:3", kind: "item", title: "L3", parent: "section:s1", r: 12 }),
			makeNode({ id: "section:s2", kind: "section", title: "Solo", parent: "course:IAL", r: 16 }),
			makeNode({ id: "item:solo", kind: "item", title: "Only child", parent: "section:s2", r: 12 }),
		];
		const edges: GraphEdge[] = [
			{ id: "e1", from: "course:IAL", to: "section:s1" },
			{ id: "e2", from: "section:s1", to: "item:1" },
			{ id: "e3", from: "section:s1", to: "item:2" },
			{ id: "e4", from: "section:s1", to: "item:3" },
			{ id: "e5", from: "course:IAL", to: "section:s2" },
			{ id: "e6", from: "section:s2", to: "item:solo" },
		];

		// Depth 1: collapse section:s1 (3 items), keep section:s2 (only 1 item).
		const d1 = collapseGraph(nodes, edges, { maxDepth: 1 });
		const s1 = d1.nodes.find((n) => n.id === "section:s1");
		expect(s1).toBeDefined();
		expect(s1!.collapsedCount).toBe(3);
		expect(s1!.r).toBeGreaterThan(16);
		expect(d1.nodes.some((n) => n.id === "item:1")).toBe(false);
		expect(d1.nodes.some((n) => n.id === "item:solo")).toBe(true);
		expect(d1.representativeOf.get("item:2")).toBe("section:s1");
		expect(d1.absorbedBy.get("section:s1")).toEqual(["item:1", "item:2", "item:3"]);
		// Original input nodes are not mutated.
		expect(nodes[1]!.r).toBe(16);
		expect(nodes[1]!.collapsedCount).toBeUndefined();

		// Depth 0: collapse everything into course:IAL (6 descendants).
		const d0 = collapseGraph(nodes, edges, { maxDepth: 0 });
		expect(d0.nodes).toHaveLength(1);
		expect(d0.nodes[0]!.id).toBe("course:IAL");
		expect(d0.nodes[0]!.collapsedCount).toBe(6);
		expect(d0.nodes[0]!.r).toBeGreaterThan(s1!.r);
		expect(d0.edges).toHaveLength(0);
	});

	it("handles crawl single-child root bridge so depth 1 collapses branches instead of the root page", () => {
		const nodes: GraphNode[] = [
			makeNode({ id: "course:WEB", kind: "course", title: "WEB", r: 22 }),
			makeNode({ id: "item:root", kind: "item", title: "Root Page", parent: "course:WEB", r: 16 }),
			makeNode({ id: "item:b1", kind: "item", title: "Branch 1", parent: "item:root", r: 14 }),
			makeNode({ id: "item:b1-1", kind: "item", title: "B1-1", parent: "item:b1", r: 12 }),
			makeNode({ id: "item:b1-2", kind: "item", title: "B1-2", parent: "item:b1", r: 12 }),
			makeNode({ id: "item:b2", kind: "item", title: "Branch 2", parent: "item:root", r: 14 }),
			makeNode({ id: "item:b2-1", kind: "item", title: "B2-1", parent: "item:b2", r: 12 }),
			makeNode({ id: "item:b2-2", kind: "item", title: "B2-2", parent: "item:b2", r: 12 }),
		];
		const edges: GraphEdge[] = nodes
			.filter((n) => n.parent !== null)
			.map((n, i) => ({ id: `e${i}`, from: n.parent!, to: n.id }));

		const d1 = collapseGraph(nodes, edges, { maxDepth: 1 });
		const ids = d1.nodes.map((n) => n.id);
		expect(ids).toContain("course:WEB");
		expect(ids).toContain("item:root");
		expect(ids).toContain("item:b1");
		expect(ids).toContain("item:b2");
		expect(ids).not.toContain("item:b1-1");
		expect(ids).not.toContain("item:b2-1");
		expect(d1.nodes.find((n) => n.id === "item:b1")!.collapsedCount).toBe(2);
		expect(d1.nodes.find((n) => n.id === "item:b2")!.collapsedCount).toBe(2);
	});

	it("remaps cross-group edges to active representatives, drops internal self-loops, and deduplicates parallel edges", () => {
		const nodes: GraphNode[] = [
			makeNode({ id: "course:A", kind: "course", title: "A", r: 20 }),
			makeNode({ id: "a1", kind: "item", title: "A1", parent: "course:A" }),
			makeNode({ id: "a2", kind: "item", title: "A2", parent: "course:A" }),
			makeNode({ id: "course:B", kind: "course", title: "B", r: 20 }),
			makeNode({ id: "b1", kind: "item", title: "B1", parent: "course:B" }),
			makeNode({ id: "b2", kind: "item", title: "B2", parent: "course:B" }),
		];
		const edges: GraphEdge[] = [
			{ id: "ea1", from: "course:A", to: "a1" },
			{ id: "ea2", from: "course:A", to: "a2" },
			{ id: "eb1", from: "course:B", to: "b1" },
			{ id: "eb2", from: "course:B", to: "b2" },
			// Internal cross-link inside A -> should be dropped as self-loop.
			{ id: "e-internal", from: "a1", to: "a2" },
			// Two cross-subject links A -> B -> should merge into a single deduplicated edge.
			{ id: "e-cross-1", from: "a1", to: "b1" },
			{ id: "e-cross-2", from: "a2", to: "b2" },
		];

		const collapsed = collapseGraph(nodes, edges, { maxDepth: 0 });
		expect(collapsed.nodes.map((n) => n.id)).toEqual(["course:A", "course:B"]);
		expect(collapsed.edges).toHaveLength(1);
		expect(collapsed.edges[0]).toMatchObject({ from: "course:A", to: "course:B" });
	});

	it("honours manual expand and collapse overrides", () => {
		const nodes: GraphNode[] = [
			makeNode({ id: "course:IAL", kind: "course", title: "IAL", r: 22 }),
			makeNode({ id: "section:s1", kind: "section", title: "S1", parent: "course:IAL", r: 16 }),
			makeNode({ id: "item:1", kind: "item", title: "I1", parent: "section:s1" }),
			makeNode({ id: "item:2", kind: "item", title: "I2", parent: "section:s1" }),
		];
		const edges: GraphEdge[] = [
			{ id: "e1", from: "course:IAL", to: "section:s1" },
			{ id: "e2", from: "section:s1", to: "item:1" },
			{ id: "e3", from: "section:s1", to: "item:2" },
		];

		// Manually expand section:s1 even when maxDepth = 1 would collapse it.
		const expanded = collapseGraph(nodes, edges, {
			maxDepth: 1,
			expandedIds: new Set(["section:s1"]),
		});
		expect(expanded.nodes).toHaveLength(4);
		expect(expanded.nodes.find((n) => n.id === "section:s1")!.collapsedCount).toBeUndefined();

		// Manually collapse section:s1 even when maxDepth = Infinity.
		const manual = collapseGraph(nodes, edges, {
			maxDepth: Infinity,
			collapsedIds: new Set(["section:s1"]),
		});
		expect(manual.nodes.map((n) => n.id)).toEqual(["course:IAL", "section:s1"]);
		expect(manual.nodes.find((n) => n.id === "section:s1")!.collapsedCount).toBe(2);
	});

	it("picks LOD maxDepth with hysteresis to prevent boundary flickering", () => {
		// Multi-subject overview zooms out into depth 0, then stays at depth 0 inside hysteresis band [0.28, 0.34].
		expect(chooseLodMaxDepth(0.25, 120, true, Infinity)).toBe(0);
		expect(chooseLodMaxDepth(0.31, 120, true, 0)).toBe(0);
		expect(chooseLodMaxDepth(0.36, 120, true, 0)).toBe(1);
		expect(chooseLodMaxDepth(0.95, 120, true, 1)).toBe(Infinity);

		// Small single-subject graphs stay expanded at normal zoom scales.
		expect(chooseLodMaxDepth(0.5, 18, false, Infinity)).toBe(Infinity);
		expect(chooseLodMaxDepth(0.15, 18, false, Infinity)).toBe(1);
	});

	it("collects ancestor chains safely even on cyclic parent pointers", () => {
		const a = makeNode({ id: "a", kind: "course", title: "A", parent: "c" });
		const b = makeNode({ id: "b", kind: "section", title: "B", parent: "a" });
		const c = makeNode({ id: "c", kind: "item", title: "C", parent: "b" });
		const byId = new Map([a, b, c].map((n) => [n.id, n]));
		expect(ancestorIds("c", byId)).toEqual(["b", "a"]);
	});

	it("keeps active on-screen nodes within an adjustable maxVisibleNodes budget by folding groups into parents", () => {
		// 1 course + 10 sections + 10 items per section = 111 nodes laid out along the X axis.
		const nodes: GraphNode[] = [makeNode({ id: "course:IAL", kind: "course", title: "IAL", r: 22, x: 0, y: 0 })];
		const edges: GraphEdge[] = [];
		for (let s = 0; s < 10; s++) {
			const sx = (s - 4.5) * 180;
			const sid = `section:s${s}`;
			nodes.push(makeNode({ id: sid, kind: "section", title: `S${s}`, parent: "course:IAL", r: 16, x: sx, y: 120 }));
			edges.push({ id: `c->${sid}`, from: "course:IAL", to: sid });
			for (let k = 0; k < 10; k++) {
				const iid = `item:${s}-${k}`;
				nodes.push(
					makeNode({
						id: iid,
						kind: "item",
						title: `I${s}-${k}`,
						parent: sid,
						r: 12,
						x: sx + (k - 4.5) * 20,
						y: 260,
					}),
				);
				edges.push({ id: `${sid}->${iid}`, from: sid, to: iid });
			}
		}

		// Tight budget (15): expands course -> 10 sections (11 nodes), keeps all 10 sections collapsed as +10 parents.
		const tight = collapseGraph(nodes, edges, { maxVisibleNodes: 15, hysteresisRatio: 0 });
		expect(tight.nodes.length).toBeLessThanOrEqual(15);
		expect(tight.onScreenCount).toBe(11);
		expect(tight.absorbedBy.size).toBe(10);

		// Medium budget (45): 11 + 3*10 = 41 nodes (3 sections closest to center expand, 7 stay collapsed).
		const medium = collapseGraph(nodes, edges, { maxVisibleNodes: 45, hysteresisRatio: 0 });
		expect(medium.nodes.length).toBeLessThanOrEqual(45);
		expect(medium.nodes.length).toBe(41);
		expect(medium.absorbedBy.size).toBe(7);
		// Sections closest to center (x = 0) are s4 (-90) and s5 (+90) -> must be expanded first.
		expect(medium.absorbedBy.has("section:s4")).toBe(false);
		expect(medium.absorbedBy.has("section:s5")).toBe(false);
		// Far edge sections stay collapsed with larger radii.
		expect(medium.absorbedBy.has("section:s0")).toBe(true);
		expect(medium.nodes.find((n) => n.id === "section:s0")!.r).toBeGreaterThan(16);

		// Large budget (150): everything unfolds cleanly.
		const full = collapseGraph(nodes, edges, { maxVisibleNodes: 150, hysteresisRatio: 0 });
		expect(full.nodes).toHaveLength(111);
		expect(full.absorbedBy.size).toBe(0);
	});

	it("prioritizes on-screen groups for the budget while keeping off-screen subjects collapsed", () => {
		const buildSubject = (code: string, ox: number): { nodes: GraphNode[]; edges: GraphEdge[] } => {
			const nodes: GraphNode[] = [makeNode({ id: `course:${code}`, kind: "course", title: code, r: 22, x: ox, y: 0 })];
			const edges: GraphEdge[] = [];
			for (let s = 0; s < 3; s++) {
				const sid = `section:${code}:${s}`;
				const sx = ox + (s - 1) * 140;
				nodes.push(makeNode({ id: sid, kind: "section", title: `${code}-S${s}`, parent: `course:${code}`, r: 16, x: sx, y: 100 }));
				edges.push({ id: `${code}->${sid}`, from: `course:${code}`, to: sid });
				for (let k = 0; k < 6; k++) {
					const iid = `item:${code}:${s}:${k}`;
					nodes.push(makeNode({ id: iid, kind: "item", title: `${code}-${s}-${k}`, parent: sid, r: 12, x: sx + k * 15, y: 200 }));
					edges.push({ id: `${sid}->${iid}`, from: sid, to: iid });
				}
			}
			return { nodes, edges };
		};

		const a = buildSubject("IAL", 0);
		const b = buildSubject("IOS", 4000);
		const nodes = [...a.nodes, ...b.nodes];
		const edges = [...a.edges, ...b.edges];

		// Viewport focused on Subject A (22 total nodes in A) with budget = 25 -> A fully unfolds, off-screen B stays collapsed!
		const viewA = collapseGraph(nodes, edges, {
			maxVisibleNodes: 25,
			viewportRect: { minX: -400, minY: -200, maxX: 400, maxY: 400 },
			hysteresisRatio: 0,
		});
		expect(viewA.onScreenCount).toBe(22);
		expect(viewA.absorbedBy.has("course:IOS")).toBe(true);
		expect(viewA.absorbedBy.has("course:IAL")).toBe(false);
		expect(viewA.nodes.some((n) => n.id === "item:IAL:0:0")).toBe(true);
		expect(viewA.nodes.some((n) => n.id === "item:IOS:0:0")).toBe(false);

		// Pan viewport over to Subject B -> B unfolds and A collapses!
		const viewB = collapseGraph(nodes, edges, {
			maxVisibleNodes: 25,
			viewportRect: { minX: 3600, minY: -200, maxX: 4400, maxY: 400 },
			hysteresisRatio: 0,
		});
		expect(viewB.onScreenCount).toBe(22);
		expect(viewB.absorbedBy.has("course:IAL")).toBe(true);
		expect(viewB.absorbedBy.has("course:IOS")).toBe(false);
	});

	it("applies hysteresis for previously expanded parents so small budget fluctuations do not flicker", () => {
		const nodes: GraphNode[] = [
			makeNode({ id: "course:A", kind: "course", title: "A", r: 22, x: 0, y: 0 }),
			makeNode({ id: "section:s1", kind: "section", title: "S1", parent: "course:A", r: 16, x: 0, y: 80 }),
			...Array.from({ length: 10 }, (_, k) =>
				makeNode({ id: `item:${k}`, kind: "item", title: `I${k}`, parent: "section:s1", r: 12, x: k * 10, y: 160 }),
			),
		];
		const edges = nodes.filter((n) => n.parent !== null).map((n) => ({ id: `${n.parent}->${n.id}`, from: n.parent!, to: n.id }));

		// Total nodes = 12. With budget = 11 and no hysteresis, section:s1 stays collapsed (2 nodes <= 11).
		const fresh = collapseGraph(nodes, edges, { maxVisibleNodes: 11, hysteresisRatio: 0 });
		expect(fresh.absorbedBy.has("section:s1")).toBe(true);

		// If section:s1 was previously expanded and 15% hysteresis applies (stayBudget = ceil(11 * 1.15) = 13 >= 12), it stays expanded.
		const steady = collapseGraph(nodes, edges, {
			maxVisibleNodes: 11,
			previouslyExpandedIds: new Set(["course:A", "section:s1"]),
			hysteresisRatio: 0.15,
		});
		expect(steady.absorbedBy.has("section:s1")).toBe(false);
		expect(steady.nodes).toHaveLength(12);
	});

	it("counts the hidden children of a big group as near their parent on a live graph, not at their far layout spots", () => {
		const nodes: GraphNode[] = [
			makeNode({ id: "course:A", kind: "course", title: "A", r: 32 }),
			...["s1", "s2"].flatMap((s, i) => [
				makeNode({ id: s, kind: "section", title: s, parent: "course:A", r: 21, x: 200, y: i * 200 }),
				...Array.from({ length: 100 }, (_, k) =>
					makeNode({ id: `${s}:${k}`, kind: "item", title: `I${k}`, parent: s, x: 7000 * Math.cos(k), y: 7000 * Math.sin(k) }),
				),
			]),
		];
		const edges = nodes.filter((n) => n.parent !== null).map((n) => ({ id: `${n.parent}->${n.id}`, from: n.parent!, to: n.id }));
		const at = (positions: [string, number, number][], view: number) =>
			collapseGraph(nodes, edges, {
				maxVisibleNodes: 80,
				hysteresisRatio: 0,
				positions: new Map(positions.map(([id, x, y]) => [id, { x, y }])),
				viewportRect: { minX: 200 - view, minY: -view, maxX: 200 + view, maxY: view },
			});
		// All 200 children would show up on this screen, so both groups stay closed, also when only the hub was ever drawn.
		expect(at([["course:A", 0, 0], ["s1", 200, 0], ["s2", 200, 200]], 1500).nodes).toHaveLength(3);
		expect(at([["course:A", 0, 0]], 1500).nodes).toHaveLength(3);
		// Close to one group only a part of it is on screen, so it opens.
		const close = at([["course:A", 0, 0], ["s1", 200, 0], ["s2", 200, 1500]], 200);
		expect(close.absorbedBy.has("s1")).toBe(false);
		expect(close.absorbedBy.has("s2")).toBe(true);
	});
});
