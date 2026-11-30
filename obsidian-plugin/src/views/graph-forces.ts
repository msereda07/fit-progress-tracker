// Obsidian-style force simulation for the study graph. Must not import "obsidian".
// The config keys, defaults and slider ranges are those of Obsidian's own graph
// view (`.obsidian/graph.json`), so a vault's graph settings carry over as-is.

import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import type { Simulation, SimulationLinkDatum, SimulationNodeDatum } from "d3-force";
import { NODE_TYPES } from "./graph-layout";
import type { GraphEdge, GraphLayout, GraphNode, NodeType } from "./graph-layout";

export interface GraphConfig {
	showAttachments: boolean;
	/** Node types hidden by the legend's type chips (study graph only; not part of Obsidian's graph.json). */
	hiddenTypes: readonly NodeType[];
	showArrow: boolean;
	textFadeMultiplier: number;
	nodeSizeMultiplier: number;
	lineSizeMultiplier: number;
	centerStrength: number;
	repelStrength: number;
	linkStrength: number;
	linkDistance: number;
}

export type GraphSliderKey = Exclude<keyof GraphConfig, "showAttachments" | "showArrow" | "hiddenTypes">;

export const OBSIDIAN_GRAPH_DEFAULTS: GraphConfig = {
	showAttachments: false,
	hiddenTypes: [],
	showArrow: false,
	textFadeMultiplier: 0,
	nodeSizeMultiplier: 1,
	lineSizeMultiplier: 1,
	centerStrength: 0.518713248970312,
	repelStrength: 10,
	linkStrength: 1,
	linkDistance: 250,
};

export const GRAPH_SLIDERS: Record<GraphSliderKey, { label: string; min: number; max: number; step: number }> = {
	textFadeMultiplier: { label: "Text fade threshold", min: -3, max: 3, step: 0.1 },
	nodeSizeMultiplier: { label: "Node size", min: 0.1, max: 5, step: 0.01 },
	lineSizeMultiplier: { label: "Link thickness", min: 0.1, max: 5, step: 0.01 },
	centerStrength: { label: "Center force", min: 0, max: 1, step: 0.01 },
	repelStrength: { label: "Repel force", min: 0, max: 20, step: 0.01 },
	linkStrength: { label: "Link force", min: 0, max: 1, step: 0.01 },
	linkDistance: { label: "Link distance", min: 30, max: 500, step: 1 },
};

export const DISPLAY_SLIDERS: readonly GraphSliderKey[] = ["textFadeMultiplier", "nodeSizeMultiplier", "lineSizeMultiplier"];
export const FORCE_SLIDERS: readonly GraphSliderKey[] = ["centerStrength", "repelStrength", "linkStrength", "linkDistance"];

/** Keep the known keys of a graph.json (or saved settings) object, clamped to the slider ranges. */
export function parseGraphConfig(raw: unknown): Partial<GraphConfig> {
	if (typeof raw !== "object" || raw === null) return {};
	const source = raw as Record<string, unknown>;
	const config: Partial<GraphConfig> = {};
	for (const key of ["showAttachments", "showArrow"] as const) {
		const value = source[key];
		if (typeof value === "boolean") config[key] = value;
	}
	if (Array.isArray(source.hiddenTypes)) {
		config.hiddenTypes = NODE_TYPES.filter((t) => (source.hiddenTypes as unknown[]).includes(t));
	}
	for (const key of Object.keys(GRAPH_SLIDERS) as GraphSliderKey[]) {
		const value = source[key];
		const { min, max } = GRAPH_SLIDERS[key];
		if (typeof value === "number" && Number.isFinite(value)) config[key] = Math.min(max, Math.max(min, value));
	}
	return config;
}

// Obsidian's force units are not d3's; these factors make its defaults settle into a
// comparable picture for this graph's node sizes (items are 12-30 px radius).
export const REPEL_SCALE = 30;
export const CENTER_SCALE = 0.1;
export const COLLIDE_PADDING = 6;
/** Ticks run before the first paint: the shape is then within ~1% of settled, so Fit holds while the rest animates. */
export const WARMUP_TICKS = 120;

export interface SimNode extends SimulationNodeDatum {
	id: string;
	node: GraphNode;
	x: number;
	y: number;
}

export interface SimLink extends SimulationLinkDatum<SimNode> {
	id: string;
	from: string;
	to: string;
}

export type GraphSimulation = Simulation<SimNode, SimLink>;

export interface Point {
	x: number;
	y: number;
}

/**
 * Simulation nodes for `visible`. Known nodes keep their last position; a new node is
 * placed at its layout offset from its parent's current position, else at its layout spot.
 */
export function seedNodes(layout: GraphLayout, visible: readonly GraphNode[], positions: ReadonlyMap<string, Point>): SimNode[] {
	const layoutById = new Map(layout.nodes.map((n) => [n.id, n]));
	return visible.map((node) => {
		const known = positions.get(node.id);
		if (known) return { id: node.id, node, x: known.x, y: known.y };
		const parent = node.parent ? layoutById.get(node.parent) : undefined;
		const parentAt = node.parent ? positions.get(node.parent) : undefined;
		if (parent && parentAt) return { id: node.id, node, x: parentAt.x + node.x - parent.x, y: parentAt.y + node.y - parent.y };
		return { id: node.id, node, x: node.x, y: node.y };
	});
}

/** A stopped simulation over `nodes` and the edges between them; drive it with tick() or restart(). */
export function createSimulation(
	nodes: SimNode[],
	edges: readonly GraphEdge[],
	config: GraphConfig,
): { simulation: GraphSimulation; links: SimLink[] } {
	const ids = new Set(nodes.map((n) => n.id));
	const links: SimLink[] = edges
		.filter((e) => ids.has(e.from) && ids.has(e.to))
		.map((e) => ({ id: e.id, from: e.from, to: e.to, source: e.from, target: e.to }));
	const simulation = forceSimulation<SimNode, SimLink>(nodes).stop();
	configureForces(simulation, links, config);
	return { simulation, links };
}

/** (Re)apply the Forces and node size of `config`; call restart() afterwards to animate. */
export function configureForces(simulation: GraphSimulation, links: SimLink[], config: GraphConfig): void {
	const degree = new Map<string, number>();
	for (const link of links) {
		degree.set(link.from, (degree.get(link.from) ?? 0) + 1);
		degree.set(link.to, (degree.get(link.to) ?? 0) + 1);
	}
	// d3's default link strength (1 / smaller degree) scaled by Obsidian's link force.
	const linkStrength = (link: SimLink) =>
		config.linkStrength / Math.max(1, Math.min(degree.get(link.from) ?? 1, degree.get(link.to) ?? 1));
	simulation
		.force(
			"link",
			forceLink<SimNode, SimLink>(links)
				.id((n) => n.id)
				.distance(config.linkDistance)
				.strength(linkStrength),
		)
		.force("charge", forceManyBody<SimNode>().strength(-config.repelStrength * REPEL_SCALE))
		.force("x", forceX<SimNode>(0).strength(config.centerStrength * CENTER_SCALE))
		.force("y", forceY<SimNode>(0).strength(config.centerStrength * CENTER_SCALE))
		.force("collide", forceCollide<SimNode>((n) => n.node.r * config.nodeSizeMultiplier + COLLIDE_PADDING));
}

export function neighbourMap(links: readonly SimLink[]): Map<string, Set<string>> {
	const map = new Map<string, Set<string>>();
	const add = (a: string, b: string) => {
		const set = map.get(a) ?? new Set<string>();
		set.add(b);
		map.set(a, set);
	};
	for (const link of links) {
		add(link.from, link.to);
		add(link.to, link.from);
	}
	return map;
}

/** Edge drawn between the node outlines (so an arrowhead touches the target); null when they overlap. */
export function edgeSegment(from: Point, fromR: number, to: Point, toR: number): { x1: number; y1: number; x2: number; y2: number } | null {
	const dx = to.x - from.x;
	const dy = to.y - from.y;
	const length = Math.hypot(dx, dy);
	if (length <= fromR + toR) return null;
	const ux = dx / length;
	const uy = dy / length;
	return { x1: from.x + ux * fromR, y1: from.y + uy * fromR, x2: to.x - ux * toR, y2: to.y - uy * toR };
}

const LABEL_FADE_START = 0.3;
const LABEL_FADE_END = 0.6;

/**
 * Label opacity at a zoom level: labels fade out as you zoom out, like Obsidian.
 * A higher text fade threshold hides them sooner; each step of 1 doubles the zoom needed.
 */
export function labelOpacity(scale: number, textFadeMultiplier: number): number {
	const visible = scale * 2 ** -textFadeMultiplier;
	return Math.min(1, Math.max(0, (visible - LABEL_FADE_START) / (LABEL_FADE_END - LABEL_FADE_START)));
}
