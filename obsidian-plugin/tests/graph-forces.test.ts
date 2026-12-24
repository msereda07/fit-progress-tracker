import { describe, expect, it } from "vitest";
import type { ListItemsResult } from "../src/contract";
import {
	COLLIDE_PADDING,
	DISPLAY_SLIDERS,
	DRAG_DEPTH_DECAY,
	FORCE_SLIDERS,
	OBSIDIAN_GRAPH_DEFAULTS,
	TEXT_SLIDERS,
	WARMUP_TICKS,
	activeSimulationSubset,
	applyDragPropagation,
	applyFreezeLocks,
	branchOf,
	clampReleaseVelocity,
	clearFreezeLocks,
	createSimulation,
	dragPropagationWeights,
	hold,
	moveBranch,
	releaseHeld,
	edgeSegment,
	labelOpacity,
	maxCharsForTextWidth,
	neighbourMap,
	oneHopFreeSet,
	parseGraphConfig,
	rebindSimulation,
	seedNodes,
} from "../src/views/graph-forces";
import type { GraphConfig, SimNode } from "../src/views/graph-forces";
import { buildGraphLayout } from "../src/views/graph-layout";

const progress = { rated_items: 0, unrated_items: 0, completed_weight: 0, total_weight: 0, percent: null, bar: "" };
const sections = Array.from({ length: 4 }, (_, i) => ({ id: `s${i}`, title: `Section ${i}` }));
const data = {
	subject: { code: "IAL", title: "Algorithms", folder: "/x/IAL", manifest: "/x/IAL/IAL.toml" },
	sections,
	items: sections.flatMap((section) =>
		Array.from({ length: 5 }, (_, k) => ({
			id: `${section.id}-${k}`,
			section: section.id,
			number: String(k + 1),
			title: `Item ${k}`,
			rating: k % 2 ? k + 3 : null,
			state: "not done",
			path: null,
			address: null,
			attachments: [{ id: "a", path: "a.pdf", source_url: null }],
			progress: null,
		})),
	),
	untracked: [],
	progress,
} as unknown as ListItemsResult;
const layout = buildGraphLayout(data);
const visible = layout.nodes.filter((n) => n.kind !== "attachment");

function settle(config: GraphConfig): SimNode[] {
	const nodes = seedNodes(layout, visible, new Map());
	createSimulation(nodes, layout.edges, config).simulation.tick(300);
	return nodes;
}

function width(nodes: SimNode[]): number {
	const xs = nodes.map((n) => n.x);
	return Math.max(...xs) - Math.min(...xs);
}

describe("Obsidian graph config", () => {
	it("reads a vault graph.json: known keys kept, others ignored, out-of-range clamped", () => {
		const graphJson = {
			"collapse-filter": false,
			showAttachments: true,
			colorGroups: [{ query: "[]", color: { a: 1, rgb: 14701138 } }],
			showArrow: true,
			textFadeMultiplier: 0,
			nodeSizeMultiplier: 1.33891358024691,
			lineSizeMultiplier: "thick",
			centerStrength: 0.819753086419753,
			repelStrength: 99,
			linkStrength: 1,
			linkDistance: 161,
			scale: 0.44,
		};
		expect(parseGraphConfig(graphJson)).toEqual({
			showAttachments: true,
			textFadeMultiplier: 0,
			nodeSizeMultiplier: 1.33891358024691,
			centerStrength: 0.819753086419753,
			repelStrength: 20,
			linkStrength: 1,
			linkDistance: 161,
		});
		expect("showArrow" in OBSIDIAN_GRAPH_DEFAULTS).toBe(false);
		expect(parseGraphConfig(null)).toEqual({});
		expect(parseGraphConfig("[]")).toEqual({});
	});

	it("parses and clamps maxTextWidth and groups sliders into display, text, and forces", () => {
		expect(OBSIDIAN_GRAPH_DEFAULTS.maxTextWidth).toBe(140);
		expect(parseGraphConfig({ maxTextWidth: 260 })).toEqual({ maxTextWidth: 260 });
		expect(parseGraphConfig({ maxTextWidth: 10 })).toEqual({ maxTextWidth: 60 });
		expect(parseGraphConfig({ maxTextWidth: 9999 })).toEqual({ maxTextWidth: 480 });
		expect(parseGraphConfig({ maxTextWidth: "wide" })).toEqual({});
		expect(maxCharsForTextWidth(60)).toBeGreaterThanOrEqual(4);
		expect(maxCharsForTextWidth(360)).toBeGreaterThan(maxCharsForTextWidth(140));
		expect(DISPLAY_SLIDERS).toEqual(["maxVisibleNodes", "nodeSizeMultiplier", "lineSizeMultiplier"]);
		expect(TEXT_SLIDERS).toEqual(["textFadeMultiplier", "maxTextWidth"]);
		expect(FORCE_SLIDERS).toEqual(["centerStrength", "repelStrength", "groupRepelStrength", "linkStrength", "linkDistance"]);
	});

	it("keeps only known node types as hidden, in type order, and defaults to none hidden", () => {
		expect(parseGraphConfig({ hiddenTypes: ["video", "nope", 3, "doc", "doc"] })).toEqual({ hiddenTypes: ["doc", "video"] });
		expect(parseGraphConfig({ hiddenTypes: "doc" })).toEqual({});
		expect(OBSIDIAN_GRAPH_DEFAULTS.hiddenTypes).toEqual([]);
	});

	it("sanitizes saved nodeColors and omits nodeColors when absent from graph.json", () => {
		expect(OBSIDIAN_GRAPH_DEFAULTS.nodeColors).toEqual({});
		expect(
			parseGraphConfig({
				nodeColors: {
					"2026/IAL::course": "#4D82E8",
					"2026/IAL::item:1": "#f0a",
					"2026/IAL::item:2": "none",
					bad: "nope",
				},
			}),
		).toEqual({
			nodeColors: {
				"2026/IAL::course": "#4d82e8",
				"2026/IAL::item:1": "#ff00aa",
				"2026/IAL::item:2": "none",
			},
		});
		expect(parseGraphConfig({ nodeColors: "red" })).toEqual({});
		expect("nodeColors" in parseGraphConfig({ linkDistance: 150 })).toBe(false);
	});
});

describe("force simulation", () => {
	it("starts stopped, links only visible nodes and settles deterministically", () => {
		const nodes = seedNodes(layout, visible, new Map());
		const { simulation, links } = createSimulation(nodes, layout.edges, OBSIDIAN_GRAPH_DEFAULTS);
		expect(links).toHaveLength(visible.length - 1);
		expect(nodes.map((n) => [n.x, n.y])).toEqual(visible.map((n) => [n.x, n.y]));
		simulation.tick(WARMUP_TICKS);
		const again = seedNodes(layout, visible, new Map());
		createSimulation(again, layout.edges, OBSIDIAN_GRAPH_DEFAULTS).simulation.tick(WARMUP_TICKS);
		expect(again.map((n) => [n.x, n.y])).toEqual(nodes.map((n) => [n.x, n.y]));
	});

	it("keeps settled nodes apart", () => {
		const nodes = settle(OBSIDIAN_GRAPH_DEFAULTS);
		for (const a of nodes) {
			for (const b of nodes) {
				if (a === b) continue;
				expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.node.r + b.node.r);
			}
		}
		expect(COLLIDE_PADDING).toBeGreaterThan(0);
	});

	it("spreads with repel force and link distance, contracts with center force", () => {
		const base = width(settle(OBSIDIAN_GRAPH_DEFAULTS));
		expect(width(settle({ ...OBSIDIAN_GRAPH_DEFAULTS, repelStrength: 20 }))).toBeGreaterThan(base);
		expect(width(settle({ ...OBSIDIAN_GRAPH_DEFAULTS, linkDistance: 500 }))).toBeGreaterThan(base);
		expect(width(settle({ ...OBSIDIAN_GRAPH_DEFAULTS, centerStrength: 0, linkDistance: 30 }))).toBeLessThan(base);
	});

	it("keeps known positions and places a new node at its layout offset from its parent", () => {
		const item = visible.find((n) => n.kind === "item")!;
		const attachment = layout.nodes.find((n) => n.parent === item.id)!;
		const seeded = seedNodes(layout, [item, attachment], new Map([[item.id, { x: 1000, y: -500 }]]));
		expect(seeded[0]).toMatchObject({ x: 1000, y: -500 });
		expect(seeded[1].x).toBeCloseTo(1000 + attachment.x - item.x);
		expect(seeded[1].y).toBeCloseTo(-500 + attachment.y - item.y);
	});

	it("maps neighbours both ways", () => {
		const nodes = seedNodes(layout, visible, new Map());
		const { links } = createSimulation(nodes, layout.edges, OBSIDIAN_GRAPH_DEFAULTS);
		const neighbours = neighbourMap(links);
		const section = visible.find((n) => n.kind === "section")!;
		expect(neighbours.get(section.id)?.has(section.parent!)).toBe(true);
		expect(neighbours.get(section.parent!)?.has(section.id)).toBe(true);
		expect(neighbours.get(section.id)?.size).toBe(1 + 5);
	});

	it("only simulates on-screen nodes and pinned 1-hop boundary anchors, leaving off-screen nodes untouched", () => {
		const nodes = seedNodes(layout, visible, new Map());
		const s0Node = nodes.find((n) => n.id === "section:s0")!;
		const s2Items = nodes.filter((n) => n.node.section === "s2");
		expect(s2Items.length).toBeGreaterThan(0);

		// Tight viewport around section s0's items only (excluding course hub at 0,0 and opposite section s2).
		const s0Item = nodes.find((n) => n.node.section === "s0" && n.node.kind === "item")!;
		const rect = {
			minX: s0Item.x - 10,
			minY: s0Item.y - 10,
			maxX: s0Item.x + 10,
			maxY: s0Item.y + 10,
		};

		const subset = activeSimulationSubset(nodes, layout.edges, rect, 1, null);
		expect(subset.onScreenIds.has(s0Item.id)).toBe(true);
		// Opposite section s2 items are completely outside the active simulation subset.
		for (const far of s2Items) {
			expect(subset.nodes.some((n) => n.id === far.id)).toBe(false);
		}
		// Parent section s0 is either on-screen or pinned as a 1-hop boundary anchor.
		if (!subset.onScreenIds.has(s0Node.id)) {
			expect(subset.nodes.some((n) => n.id === s0Node.id)).toBe(true);
			expect(s0Node.pinnedAnchor).toBe(true);
			expect(s0Node.fx).toBe(s0Node.x);
			expect(s0Node.fy).toBe(s0Node.y);
		}

		const farBefore = s2Items.map((n) => [n.x, n.y]);
		const anchorBefore = [s0Node.x, s0Node.y];
		const { simulation } = createSimulation(subset.nodes, subset.links, OBSIDIAN_GRAPH_DEFAULTS);
		simulation.tick(50);

		// Off-screen nodes did NOT move at all (zero physics calculated on them).
		expect(s2Items.map((n) => [n.x, n.y])).toEqual(farBefore);
		// Pinned boundary anchor did NOT move either.
		if (s0Node.pinnedAnchor) {
			expect([s0Node.x, s0Node.y]).toEqual(anchorBefore);
		}

		// Panning viewport to include s0Node unpins it cleanly when rebinding.
		const panRect = {
			minX: s0Node.x - 10,
			minY: s0Node.y - 10,
			maxX: s0Node.x + 10,
			maxY: s0Node.y + 10,
		};
		const nextSubset = activeSimulationSubset(nodes, layout.edges, panRect, 1, null);
		expect(nextSubset.onScreenIds.has(s0Node.id)).toBe(true);
		expect(s0Node.pinnedAnchor).toBe(false);
		expect(s0Node.fx).toBeNull();
		expect(s0Node.fy).toBeNull();
		rebindSimulation(simulation, nextSubset.nodes, nextSubset.links, OBSIDIAN_GRAPH_DEFAULTS);
		expect(simulation.nodes()).toHaveLength(nextSubset.nodes.length);
	});
});

describe("drawing helpers", () => {
	it("draws edges between node outlines, or not at all when they overlap", () => {
		expect(edgeSegment({ x: 0, y: 0 }, 10, { x: 100, y: 0 }, 20)).toEqual({ x1: 10, y1: 0, x2: 80, y2: 0 });
		expect(edgeSegment({ x: 0, y: 0 }, 10, { x: 25, y: 0 }, 20)).toBeNull();
	});

	it("fades labels out when zooming out; the threshold shifts the zoom needed", () => {
		expect(labelOpacity(1, 0)).toBe(1);
		expect(labelOpacity(0.2, 0)).toBe(0);
		expect(labelOpacity(0.575, 0)).toBeCloseTo(0.5);
		expect(labelOpacity(1.15, 1)).toBeCloseTo(0.5);
		expect(labelOpacity(0.2, -3)).toBe(1);
	});
});

describe("dragging a branch", () => {
	const nodes = (): SimNode[] => seedNodes(layout, visible, new Map());

	it("takes the node and all below it, and moves pinned nodes with their pin", () => {
		const all = nodes();
		const section = all.find((n) => n.id === "section:s0")!;
		const branch = branchOf(all, section.id);
		const below = (id: string | null): boolean => id !== null && (id === section.id || below(all.find((n) => n.id === id)?.node.parent ?? null));
		expect(branch[0]).toBe(section);
		expect(branch.length).toBeGreaterThan(1);
		expect(new Set(branch)).toEqual(new Set(all.filter((n) => below(n.id))));
		expect(branchOf(all, "gone")).toEqual([]);

		const [, child] = branch;
		child!.fx = child!.x;
		child!.fy = child!.y;
		const from = { x: child!.x, y: child!.y };
		moveBranch(branch, 80, -40);
		expect(child).toMatchObject({ x: from.x + 80, y: from.y - 40, fx: from.x + 80, fy: from.y - 40 });
		expect(section.fx).toBeUndefined();
	});

	it("keeps a dropped node in its place until it is released", () => {
		const all = nodes();
		const node = all.find((n) => n.id === "section:s0")!;
		moveBranch([node], 900, 0);
		hold(node);
		const place = { x: node.x, y: node.y };
		const { simulation } = createSimulation(all, layout.edges, OBSIDIAN_GRAPH_DEFAULTS);
		activeSimulationSubset(all, layout.edges, { minX: 5000, minY: 5000, maxX: 5001, maxY: 5001 });
		activeSimulationSubset(all, layout.edges, { minX: -5000, minY: -5000, maxX: 5000, maxY: 5000 });
		applyFreezeLocks(all);
		clearFreezeLocks(all);
		simulation.alpha(1).tick(100);
		expect(node).toMatchObject(place);

		releaseHeld(all);
		simulation.alpha(1).tick(100);
		expect(node.x).toBeLessThan(place.x - 100);
	});
});

describe("drag propagation", () => {
	it("halves drag force at every BFS depth level, uses shortest path on cycles, and ignores disconnected nodes", () => {
		// a -- b -- c -- d
		//  \        |
		//   +-- e --+   (c is 2 hops via b or e; cycle a-b-c-e-a)
		// f -- g (disconnected component)
		const adj = neighbourMap([
			{ id: "ab", from: "a", to: "b", source: "a", target: "b" },
			{ id: "bc", from: "b", to: "c", source: "b", target: "c" },
			{ id: "cd", from: "c", to: "d", source: "c", target: "d" },
			{ id: "ae", from: "a", to: "e", source: "a", target: "e" },
			{ id: "ec", from: "e", to: "c", source: "e", target: "c" },
			{ id: "fg", from: "f", to: "g", source: "f", target: "g" },
		]);

		const weights = dragPropagationWeights("a", adj);
		expect(DRAG_DEPTH_DECAY).toBe(0.5);
		expect(weights.has("a")).toBe(false);
		expect(weights.get("b")).toBe(0.5);
		expect(weights.get("e")).toBe(0.5);
		expect(weights.get("c")).toBe(0.25);
		expect(weights.get("d")).toBe(0.125);
		expect(weights.has("f")).toBe(false);
		expect(weights.has("g")).toBe(false);
	});

	it("moves connected on-screen nodes by half per depth while respecting viewport culling and pinned anchors", () => {
		const nodes = seedNodes(layout, visible, new Map());
		const byId = new Map(nodes.map((n) => [n.id, n]));
		const { links } = createSimulation(nodes, layout.edges, OBSIDIAN_GRAPH_DEFAULTS);
		const adj = neighbourMap(links);

		// Dragging section s0:
		// - depth 1: course hub + s0's items -> 0.5x
		// - depth 2: other sections (s1, s2, s3) -> 0.25x
		// - depth 3: other sections' items -> 0.125x
		const s0 = byId.get("section:s0")!;
		const s0Item = nodes.find((n) => n.node.section === "s0" && n.node.kind === "item")!;
		const course = nodes.find((n) => n.node.kind === "course")!;
		const s1 = byId.get("section:s1")!;
		const s1Item = nodes.find((n) => n.node.section === "s1" && n.node.kind === "item")!;
		const s2 = byId.get("section:s2")!;
		const s3 = byId.get("section:s3")!;

		// Mark s2 as a pinned boundary anchor and exclude s3 from activeIds (off-screen).
		s2.pinnedAnchor = true;
		s2.fx = s2.x;
		s2.fy = s2.y;
		const activeIds = new Set(nodes.filter((n) => n.id !== s3.id).map((n) => n.id));

		const before = new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
		const weights = dragPropagationWeights(s0.id, adj);
		applyDragPropagation(byId, weights, 80, -40, activeIds);

		// Dragged node itself is untouched by propagation (pinned to pointer by caller).
		expect([s0.x, s0.y]).toEqual([before.get(s0.id)!.x, before.get(s0.id)!.y]);
		// Depth 1 -> half force (40, -20)
		expect(s0Item.x - before.get(s0Item.id)!.x).toBeCloseTo(40);
		expect(s0Item.y - before.get(s0Item.id)!.y).toBeCloseTo(-20);
		expect(course.x - before.get(course.id)!.x).toBeCloseTo(40);
		expect(course.y - before.get(course.id)!.y).toBeCloseTo(-20);
		// Depth 2 -> quarter force (20, -10)
		expect(s1.x - before.get(s1.id)!.x).toBeCloseTo(20);
		expect(s1.y - before.get(s1.id)!.y).toBeCloseTo(-10);
		// Depth 3 -> eighth force (10, -5)
		expect(s1Item.x - before.get(s1Item.id)!.x).toBeCloseTo(10);
		expect(s1Item.y - before.get(s1Item.id)!.y).toBeCloseTo(-5);
		// Pinned boundary anchor & off-screen node stay completely frozen
		expect([s2.x, s2.y]).toEqual([before.get(s2.id)!.x, before.get(s2.id)!.y]);
		expect([s3.x, s3.y]).toEqual([before.get(s3.id)!.x, before.get(s3.id)!.y]);
	});
});

describe("parent-outward growth and partial-subset zoom stability", () => {
	it("spawns newly added children right beside their parent when spawnFromParent is enabled", () => {
		const item = visible.find((n) => n.kind === "item")!;
		const attachment = layout.nodes.find((n) => n.parent === item.id)!;
		const seeded = seedNodes(layout, [item, attachment], new Map([[item.id, { x: 800, y: -400 }]]), {
			spawnFromParent: new Set([attachment.id]),
		});
		expect(seeded[0]).toMatchObject({ x: 800, y: -400 });
		// Child starts within a tiny radial nudge (~4px) of its parent so it grows outward smoothly.
		const dist = Math.hypot(seeded[1].x - 800, seeded[1].y - -400);
		expect(dist).toBeGreaterThan(0);
		expect(dist).toBeLessThanOrEqual(5);
	});

	it("disables origin center-pull on partial viewport subsets so zoomed-in clusters never drift to (0, 0)", () => {
		const farNode: SimNode = {
			id: "far",
			node: { ...visible[0], id: "far", x: 1000, y: 800 },
			x: 1000,
			y: 800,
		};
		const { simulation: partialSim } = createSimulation([farNode], [], OBSIDIAN_GRAPH_DEFAULTS, true);
		partialSim.tick(60);
		expect(farNode.x).toBeCloseTo(1000);
		expect(farNode.y).toBeCloseTo(800);

		const fullNode: SimNode = {
			id: "full",
			node: { ...visible[0], id: "full", x: 1000, y: 800 },
			x: 1000,
			y: 800,
		};
		const { simulation: fullSim } = createSimulation([fullNode], [], OBSIDIAN_GRAPH_DEFAULTS, false);
		fullSim.tick(60);
		// Full-graph mode still applies Obsidian's center force normally.
		expect(Math.hypot(fullNode.x, fullNode.y)).toBeLessThan(Math.hypot(1000, 800) - 100);
	});
});

describe("subject cluster repulsion and Freeze mode", () => {
	it("parses and clamps groupRepelStrength in graph config", () => {
		expect(OBSIDIAN_GRAPH_DEFAULTS.groupRepelStrength).toBeGreaterThan(0);
		expect(parseGraphConfig({ groupRepelStrength: 2.5 })).toEqual({ groupRepelStrength: 2.5 });
		expect(parseGraphConfig({ groupRepelStrength: 99 })).toEqual({ groupRepelStrength: 3 });
		expect(parseGraphConfig({ groupRepelStrength: -5 })).toEqual({ groupRepelStrength: 0 });
	});

	it("repels different subject groups into separated blobs when groupRepelStrength > 0", () => {
		const makeClusterNodes = (): SimNode[] => [
			{ id: "a1", node: { ...visible[0], id: "a1", x: -10, y: 0 }, x: -10, y: 0 },
			{ id: "a2", node: { ...visible[1], id: "a2", x: -5, y: 12 }, x: -5, y: 12 },
			{ id: "b1", node: { ...visible[2], id: "b1", x: 10, y: 0 }, x: 10, y: 0 },
			{ id: "b2", node: { ...visible[3], id: "b2", x: 5, y: -12 }, x: 5, y: -12 },
		];
		const edges = [
			{ id: "ea", from: "a1", to: "a2" },
			{ id: "eb", from: "b1", to: "b2" },
		];
		const nodeGroup = new Map([
			["a1", "IAL"],
			["a2", "IAL"],
			["b1", "IOS"],
			["b2", "IOS"],
		]);
		const centroidDistance = (ns: SimNode[]) => {
			const ax = (ns[0]!.x + ns[1]!.x) / 2;
			const ay = (ns[0]!.y + ns[1]!.y) / 2;
			const bx = (ns[2]!.x + ns[3]!.x) / 2;
			const by = (ns[2]!.y + ns[3]!.y) / 2;
			return Math.hypot(ax - bx, ay - by);
		};

		const withoutGroup = makeClusterNodes();
		createSimulation(withoutGroup, edges, { ...OBSIDIAN_GRAPH_DEFAULTS, groupRepelStrength: 0 }, false, nodeGroup).simulation.tick(120);

		const withGroup = makeClusterNodes();
		createSimulation(withGroup, edges, { ...OBSIDIAN_GRAPH_DEFAULTS, groupRepelStrength: 2.0 }, false, nodeGroup).simulation.tick(120);

		expect(centroidDistance(withGroup)).toBeGreaterThan(centroidDistance(withoutGroup) + 40);
	});

	it("freezes all nodes except the interacted node + its 1st-level children and preserves frozen pins across rebinds", () => {
		const nodes = seedNodes(layout, visible, new Map());
		const { simulation, links } = createSimulation(nodes, layout.edges, OBSIDIAN_GRAPH_DEFAULTS);
		const adj = neighbourMap(links);

		const s0 = nodes.find((n) => n.id === "section:s0")!;
		const s1 = nodes.find((n) => n.id === "section:s1")!;
		const s2 = nodes.find((n) => n.id === "section:s2")!;
		const free = oneHopFreeSet(s0.id, adj);
		expect(free.has(s0.id)).toBe(true);
		expect(free.has("course:IAL")).toBe(true);
		expect(free.has(s1.id)).toBe(false);
		expect(free.has(s2.id)).toBe(false);

		applyFreezeLocks(nodes, free);
		const lockedBefore = new Map(nodes.filter((n) => !free.has(n.id)).map((n) => [n.id, { x: n.x, y: n.y }]));

		// Give the interacted node + 1-level neighbor a kick, run ticks, and verify all other nodes stay completely fixed.
		s0.vx = 10;
		s0.vy = -8;
		simulation.alpha(0.3).tick(25);

		for (const [id, pos] of lockedBefore) {
			const node = nodes.find((n) => n.id === id)!;
			expect(node.frozenPin).toBe(true);
			expect(node.x).toBe(pos.x);
			expect(node.y).toBe(pos.y);
		}

		// Viewport rebinding must not clear frozen pins.
		const rect = { minX: -2000, minY: -2000, maxX: 2000, maxY: 2000 };
		activeSimulationSubset(nodes, layout.edges, rect, 1, null);
		expect(s1.frozenPin).toBe(true);
		expect(s1.fx).toBe(s1.x);

		// Clearing freeze unlocks every node cleanly.
		clearFreezeLocks(nodes);
		expect(s1.frozenPin).toBe(false);
		expect(s1.fx).toBeNull();
		expect(s1.fy).toBeNull();

		// Release velocity clamp caps excessive pointer flicks while preserving direction.
		const clamped = clampReleaseVelocity(100, 0, 16);
		expect(clamped.x).toBeCloseTo(16);
		expect(clamped.y).toBeCloseTo(0);
		expect(clampReleaseVelocity(3, 4, 16)).toEqual({ x: 3, y: 4 });
	});

	it("parses autoCollapseGroups toggle and maxVisibleNodes budget slider with safe clamping", () => {
		expect(OBSIDIAN_GRAPH_DEFAULTS.autoCollapseGroups).toBe(true);
		expect(OBSIDIAN_GRAPH_DEFAULTS.maxVisibleNodes).toBe(80);
		expect(parseGraphConfig({ autoCollapseGroups: false, maxVisibleNodes: 120 })).toEqual({
			autoCollapseGroups: false,
			maxVisibleNodes: 120,
		});
		expect(parseGraphConfig({ maxVisibleNodes: 2 })).toEqual({ maxVisibleNodes: 10 });
		expect(parseGraphConfig({ maxVisibleNodes: 9999 })).toEqual({ maxVisibleNodes: 400 });
		expect(parseGraphConfig({ autoCollapseGroups: "yes", maxVisibleNodes: "many" })).toEqual({});
	});

	it("on overall multi-subject graphs, subject gravity and charge affect only each subject's own items", () => {
		const makeSubjectNodes = (subject: string, offsetX: number, count: number): SimNode[] =>
			Array.from({ length: count }, (_, i) => {
				const angle = i === 0 ? 0 : ((i - 1) / Math.max(1, count - 1)) * Math.PI * 2;
				const radius = i === 0 ? 0 : 180;
				const x = offsetX + Math.cos(angle) * radius;
				const y = Math.sin(angle) * radius;
				return {
					id: `${subject}:${i}`,
					node: {
						id: `${subject}:${i}`,
						kind: i === 0 ? "course" : "item",
						title: `${subject}-${i}`,
						label: `${subject}-${i}`,
						section: null,
						number: null,
						address: null,
						rating: null,
						state: null,
						path: null,
						parent: i === 0 ? null : `${subject}:0`,
						r: i === 0 ? 22 : 12,
						x,
						y,
						tone: "todo",
						dashed: false,
						subjectGroup: subject,
					},
					x,
					y,
				};
			});

		const runScenario = (extraSubjectNodes: SimNode[], centerStrength = 0.9) => {
			const ial = makeSubjectNodes("IAL", -2000, 5);
			const all = [...ial, ...extraSubjectNodes];
			const edges = all
				.filter((s) => s.node.parent !== null)
				.map((s) => ({ id: `${s.node.parent}->${s.id}`, from: s.node.parent!, to: s.id }));
			const nodeGroup = new Map(all.map((s) => [s.id, s.node.subjectGroup!]));
			const cfg: GraphConfig = {
				...OBSIDIAN_GRAPH_DEFAULTS,
				centerStrength,
				repelStrength: 15,
				groupRepelStrength: 1.0,
			};
			createSimulation(all, edges, cfg, false, nodeGroup, { multiSubject: true }).simulation.tick(60);
			return { ial, all };
		};

		// Scenario 1: IAL at x=-2000 alongside a small IOS subject far away at x=+2000.
		const s1 = runScenario(makeSubjectNodes("IOS", 2000, 3), 0.9);
		// Scenario 2: IAL at x=-2000 alongside a huge heavy IOS subject at x=+2500.
		const s2 = runScenario(makeSubjectNodes("IOS", 2500, 30), 0.9);
		// Scenario 3: Same as s1, but with centerStrength = 0.
		const sZeroGravity = runScenario(makeSubjectNodes("IOS", 2000, 3), 0);

		// Subject gravity keeps IAL centered around its OWN center (~ -2000), NOT dragged toward global origin (0, 0).
		const centroid1 = s1.ial.reduce((sum, n) => sum + n.x, 0) / s1.ial.length;
		expect(Math.abs(centroid1 - -2000)).toBeLessThan(20);

		// Subject gravity pulls IAL's own items tighter around IAL's center than with zero gravity.
		const spread = (nodes: SimNode[], cx: number) =>
			nodes.slice(1).reduce((sum, n) => sum + Math.hypot(n.x - cx, n.y), 0) / (nodes.length - 1);
		expect(spread(s1.ial, centroid1)).toBeLessThan(spread(sZeroGravity.ial, -2000));

		// Changing the other subject's size/position far away has ZERO effect on IAL's items
		// (neither subject gravity nor subject charge crosses subject boundaries).
		for (let i = 0; i < s1.ial.length; i++) {
			expect(s1.ial[i]!.x).toBeCloseTo(s2.ial[i]!.x, 6);
			expect(s1.ial[i]!.y).toBeCloseTo(s2.ial[i]!.y, 6);
		}
	});

	it("handles overcrowded stacked hubs deterministically without NaNs and spreads nodes apart", () => {
		const count = 400;
		const makeStacked = (): SimNode[] =>
			Array.from({ length: count }, (_, i) => ({
				id: `n:${i}`,
				node: {
					id: `n:${i}`,
					kind: i === 0 ? "course" : "item",
					title: `n-${i}`,
					label: `n-${i}`,
					section: null,
					number: null,
					address: null,
					rating: null,
					state: null,
					path: null,
					parent: i === 0 ? null : "n:0",
					r: i === 0 ? 22 : 12,
					x: 0,
					y: 0,
					tone: "todo",
					dashed: false,
				},
				x: 0,
				y: 0,
			}));

		const a = makeStacked();
		const b = makeStacked();
		const edges = a.slice(1).map((n) => ({ id: `e:${n.id}`, from: "n:0", to: n.id }));

		createSimulation(a, edges, OBSIDIAN_GRAPH_DEFAULTS).simulation.tick(WARMUP_TICKS);
		createSimulation(b, edges, OBSIDIAN_GRAPH_DEFAULTS).simulation.tick(WARMUP_TICKS);

		let spreadCount = 0;
		for (let i = 0; i < count; i++) {
			expect(Number.isFinite(a[i]!.x)).toBe(true);
			expect(Number.isFinite(a[i]!.y)).toBe(true);
			expect(a[i]!.x).toBe(b[i]!.x);
			expect(a[i]!.y).toBe(b[i]!.y);
			if (Math.hypot(a[i]!.x, a[i]!.y) > 20) spreadCount++;
		}
		expect(spreadCount).toBeGreaterThan(count * 0.8);
	});

	it("auto-sleeps live rAF loop early when kinetic movement settles", () => {
		const origRaf = globalThis.requestAnimationFrame;
		const origCancel = globalThis.cancelAnimationFrame;
		let nextId = 1;
		const pending = new Map<number, FrameRequestCallback>();
		globalThis.requestAnimationFrame = (cb) => {
			const id = nextId++;
			pending.set(id, cb);
			return id;
		};
		globalThis.cancelAnimationFrame = (id) => {
			pending.delete(id);
		};

		try {
			const nodes = seedNodes(layout, visible, new Map());
			const { simulation } = createSimulation(nodes, layout.edges, OBSIDIAN_GRAPH_DEFAULTS);
			simulation.tick(WARMUP_TICKS);

			let ticks = 0;
			let ended = false;
			simulation
				.on("tick", () => {
					ticks++;
				})
				.on("end", () => {
					ended = true;
				});

			simulation.alpha(0.08).alphaTarget(0).restart();
			for (let frame = 0; frame < 80 && pending.size > 0; frame++) {
				const callbacks = [...pending.entries()];
				pending.clear();
				for (const [, cb] of callbacks) cb(frame * 16);
			}

			expect(ended).toBe(true);
			expect(ticks).toBeGreaterThan(0);
			expect(ticks).toBeLessThan(60);

			// The speed of the layout does not depend on the display.
			for (const hz of [60, 75, 144]) {
				ticks = 0;
				simulation.alpha(1).alphaTarget(1).restart();
				for (let frame = 0; frame < hz; frame++) {
					const callbacks = [...pending.values()];
					pending.clear();
					for (const cb of callbacks) cb((frame * 1000) / hz);
				}
				simulation.stop();
				expect(Math.abs(ticks - 60), `${hz} Hz: ${ticks}`).toBeLessThanOrEqual(2);
			}
		} finally {
			globalThis.requestAnimationFrame = origRaf;
			globalThis.cancelAnimationFrame = origCancel;
		}
	});
});
