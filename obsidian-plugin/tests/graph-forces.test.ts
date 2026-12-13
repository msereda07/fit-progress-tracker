import { describe, expect, it } from "vitest";
import type { ListItemsResult } from "../src/contract";
import {
	COLLIDE_PADDING,
	OBSIDIAN_GRAPH_DEFAULTS,
	WARMUP_TICKS,
	createSimulation,
	edgeSegment,
	labelOpacity,
	neighbourMap,
	parseGraphConfig,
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
			showArrow: true,
			textFadeMultiplier: 0,
			nodeSizeMultiplier: 1.33891358024691,
			centerStrength: 0.819753086419753,
			repelStrength: 20,
			linkStrength: 1,
			linkDistance: 161,
		});
		expect(parseGraphConfig(null)).toEqual({});
		expect(parseGraphConfig("[]")).toEqual({});
	});

	it("keeps only known node types as hidden, in type order, and defaults to none hidden", () => {
		expect(parseGraphConfig({ hiddenTypes: ["video", "nope", 3, "doc", "doc"] })).toEqual({ hiddenTypes: ["doc", "video"] });
		expect(parseGraphConfig({ hiddenTypes: "doc" })).toEqual({});
		expect(OBSIDIAN_GRAPH_DEFAULTS.hiddenTypes).toEqual([]);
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
});

describe("drawing helpers", () => {
	it("draws edges between node outlines, or not at all when they overlap", () => {
		expect(edgeSegment({ x: 0, y: 0 }, 10, { x: 100, y: 0 }, 20)).toEqual({ x1: 10, y1: 0, x2: 80, y2: 0 });
		expect(edgeSegment({ x: 0, y: 0 }, 10, { x: 25, y: 0 }, 20)).toBeNull();
	});

	it("fades labels out when zooming out; the threshold shifts the zoom needed", () => {
		expect(labelOpacity(1, 0)).toBe(1);
		expect(labelOpacity(0.2, 0)).toBe(0);
		expect(labelOpacity(0.45, 0)).toBeCloseTo(0.5);
		expect(labelOpacity(0.9, 1)).toBeCloseTo(0.5);
		expect(labelOpacity(0.2, -3)).toBe(1);
	});
});
