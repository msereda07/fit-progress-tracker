// Obsidian-style force simulation for the study graph. Must not import "obsidian".
// The config keys, defaults and slider ranges are those of Obsidian's own graph
// view (`.obsidian/graph.json`), so a vault's graph settings carry over as-is.

import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import type { Simulation, SimulationLinkDatum, SimulationNodeDatum } from "d3-force";
import { isNodeInRect, NODE_TYPES } from "./graph-layout";
import type { GraphEdge, GraphLayout, GraphNode, NodeType, WorldRect } from "./graph-layout";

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
	groupRepelStrength: number;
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
	groupRepelStrength: 1.2,
	linkStrength: 1,
	linkDistance: 250,
};

export const GRAPH_SLIDERS: Record<GraphSliderKey, { label: string; min: number; max: number; step: number }> = {
	textFadeMultiplier: { label: "Text fade threshold", min: -3, max: 3, step: 0.1 },
	nodeSizeMultiplier: { label: "Node size", min: 0.1, max: 5, step: 0.01 },
	lineSizeMultiplier: { label: "Link thickness", min: 0.1, max: 5, step: 0.01 },
	centerStrength: { label: "Center force", min: 0, max: 1, step: 0.01 },
	repelStrength: { label: "Repel force", min: 0, max: 20, step: 0.01 },
	groupRepelStrength: { label: "Subject separation", min: 0, max: 3, step: 0.05 },
	linkStrength: { label: "Link force", min: 0, max: 1, step: 0.01 },
	linkDistance: { label: "Link distance", min: 30, max: 500, step: 1 },
};

export const DISPLAY_SLIDERS: readonly GraphSliderKey[] = ["textFadeMultiplier", "nodeSizeMultiplier", "lineSizeMultiplier"];
export const FORCE_SLIDERS: readonly GraphSliderKey[] = [
	"centerStrength",
	"repelStrength",
	"groupRepelStrength",
	"linkStrength",
	"linkDistance",
];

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
const GROUP_GAP = 140;
const GROUP_COHESION_SCALE = 0.065;
const GROUP_OVERLAP_PUSH = 26;
const GROUP_SOFT_PUSH = 7;
const CROSS_NODE_RANGE = 260;
const CROSS_NODE_REPEL = 420;
const CROSS_NODE_MAX_COUNT = 450;

export interface SimNode extends SimulationNodeDatum {
	id: string;
	node: GraphNode;
	x: number;
	y: number;
	/** True when temporarily pinned (`fx`/`fy`) solely because this node is an off-screen 1-hop boundary anchor. */
	pinnedAnchor?: boolean;
	/** True when pinned in place by Freeze mode (unfrozen only when directly interacted or 1-level child). */
	frozenPin?: boolean;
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

export interface ActiveSimSubset {
	/** Nodes passed to d3-force: on-screen nodes plus temporarily pinned 1-hop boundary anchors. */
	nodes: SimNode[];
	/** Edges incident to at least one on-screen node. */
	links: SimLink[];
	/** Ids of nodes actually inside `rect` (or currently dragged). */
	onScreenIds: Set<string>;
}

export const SPAWN_OFFSET = 4;

export interface SeedOptions {
	/**
	 * When true or containing a new node's id, spawn that node at its parent's current position
	 * (with a tiny radial nudge) so it smoothly grows outward under force simulation + CSS animation.
	 */
	spawnFromParent?: boolean | ReadonlySet<string>;
}

/**
 * Simulation nodes for `visible`. Known nodes keep their last position; a new node is placed
 * either right at its parent's current position (when `spawnFromParent` applies) or at its layout
 * offset from its parent's current position, else at its layout spot.
 */
export function seedNodes(
	layout: GraphLayout,
	visible: readonly GraphNode[],
	positions: ReadonlyMap<string, Point>,
	options?: SeedOptions,
): SimNode[] {
	const layoutById = new Map(layout.nodes.map((n) => [n.id, n]));
	const spawnOpt = options?.spawnFromParent;
	const shouldSpawnFromParent = (id: string): boolean =>
		spawnOpt === true || (spawnOpt !== undefined && spawnOpt !== false && spawnOpt.has(id));

	const findKnownAncestor = (node: GraphNode): { ancestor: GraphNode; at: Point } | null => {
		let curId = node.parent;
		const seen = new Set<string>([node.id]);
		while (curId && !seen.has(curId)) {
			seen.add(curId);
			const at = positions.get(curId);
			const ancestor = layoutById.get(curId);
			if (at && ancestor) return { ancestor, at };
			curId = ancestor?.parent ?? null;
		}
		return null;
	};

	return visible.map((node, index) => {
		const known = positions.get(node.id);
		if (known) return { id: node.id, node, x: known.x, y: known.y };
		if (shouldSpawnFromParent(node.id)) {
			const hit = findKnownAncestor(node);
			if (hit) {
				const dx = node.x - hit.ancestor.x;
				const dy = node.y - hit.ancestor.y;
				const dist = Math.hypot(dx, dy);
				const angle = dist > 1e-3 ? Math.atan2(dy, dx) : index * 2.399963229728653; // golden angle fallback
				return {
					id: node.id,
					node,
					x: hit.at.x + Math.cos(angle) * SPAWN_OFFSET,
					y: hit.at.y + Math.sin(angle) * SPAWN_OFFSET,
				};
			}
		}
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
	isPartialSubset = false,
	nodeGroup?: ReadonlyMap<string, string>,
): { simulation: GraphSimulation; links: SimLink[] } {
	const ids = new Set(nodes.map((n) => n.id));
	const links: SimLink[] = edges
		.filter((e) => ids.has(e.from) && ids.has(e.to))
		.map((e) => ({ id: e.id, from: e.from, to: e.to, source: e.from, target: e.to }));
	const simulation = forceSimulation<SimNode, SimLink>(nodes).stop();
	configureForces(simulation, links, config, isPartialSubset, nodeGroup);
	return { simulation, links };
}

/**
 * Selects only nodes inside `rect` (plus pinned 1-hop boundary anchors so edges stay taut)
 * for force calculation. Off-screen non-boundary nodes are excluded from d3-force and stay frozen.
 */
export function activeSimulationSubset(
	allNodes: readonly SimNode[],
	allEdges: readonly GraphEdge[],
	rect: WorldRect,
	sizeMultiplier = 1,
	draggedId: string | null = null,
): ActiveSimSubset {
	const onScreenIds = new Set<string>();
	const byId = new Map<string, SimNode>();
	for (const node of allNodes) {
		byId.set(node.id, node);
		if (node.id === draggedId || isNodeInRect(node, node.node.r, node.node.kind, rect, sizeMultiplier)) {
			onScreenIds.add(node.id);
		}
	}

	const boundaryIds = new Set<string>();
	const links: SimLink[] = [];
	for (const edge of allEdges) {
		if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
		const fromOn = onScreenIds.has(edge.from);
		const toOn = onScreenIds.has(edge.to);
		if (!fromOn && !toOn) continue;
		if (!fromOn) boundaryIds.add(edge.from);
		if (!toOn) boundaryIds.add(edge.to);
		links.push({ id: edge.id, from: edge.from, to: edge.to, source: edge.from, target: edge.to });
	}

	const nodes: SimNode[] = [];
	for (const node of allNodes) {
		if (onScreenIds.has(node.id)) {
			if (node.pinnedAnchor) {
				node.pinnedAnchor = false;
				if (node.id !== draggedId && !node.frozenPin) {
					node.fx = null;
					node.fy = null;
				}
			}
			nodes.push(node);
		} else if (boundaryIds.has(node.id)) {
			if (!node.frozenPin) {
				node.pinnedAnchor = true;
				node.fx = node.x;
				node.fy = node.y;
			}
			node.vx = 0;
			node.vy = 0;
			nodes.push(node);
		} else {
			if (node.pinnedAnchor) {
				node.pinnedAnchor = false;
				if (!node.frozenPin) {
					node.fx = null;
					node.fy = null;
				}
			}
			node.vx = 0;
			node.vy = 0;
		}
	}

	return { nodes, links, onScreenIds };
}

/** Rebinds an existing simulation to a new viewport-culled active subset without losing node positions. */
export function rebindSimulation(
	simulation: GraphSimulation,
	activeNodes: SimNode[],
	activeLinks: SimLink[],
	config: GraphConfig,
	isPartialSubset = false,
	nodeGroup?: ReadonlyMap<string, string>,
): void {
	simulation.nodes(activeNodes);
	configureForces(simulation, activeLinks, config, isPartialSubset, nodeGroup);
}

/**
 * Custom force that keeps each subject/branch cohesive while strongly repelling nodes and centroids
 * of *different* subjects so the graph naturally separates into clean, readable blobs.
 */
function createSubjectClusterForce(
	nodeGroup: ReadonlyMap<string, string>,
	strength: number,
	sizeMultiplier: number,
	isPartialSubset: boolean,
) {
	let simNodes: SimNode[] = [];

	const force = (alpha: number): void => {
		if (strength <= 0 || simNodes.length < 2) return;
		const buckets = new Map<string, SimNode[]>();
		for (const node of simNodes) {
			const gid = nodeGroup.get(node.id);
			if (!gid) continue;
			const list = buckets.get(gid) ?? [];
			list.push(node);
			buckets.set(gid, list);
		}
		if (buckets.size < 2) return;

		interface ClusterStats {
			id: string;
			nodes: SimNode[];
			cx: number;
			cy: number;
			radius: number;
		}
		const clusters: ClusterStats[] = [];
		for (const [id, list] of buckets) {
			let sumX = 0;
			let sumY = 0;
			for (const n of list) {
				sumX += n.x;
				sumY += n.y;
			}
			const cx = sumX / list.length;
			const cy = sumY / list.length;
			let radius = 48;
			for (const n of list) {
				radius = Math.max(radius, Math.hypot(n.x - cx, n.y - cy) + n.node.r * sizeMultiplier + 24);
			}
			clusters.push({ id, nodes: list, cx, cy, radius });
		}

		// 1. Gentle intra-group cohesion so sibling nodes stay grouped as a blob (disabled when zoomed into a partial subset).
		if (!isPartialSubset) {
			const pull = GROUP_COHESION_SCALE * strength * alpha;
			for (const c of clusters) {
				if (c.nodes.length <= 1) continue;
				for (const n of c.nodes) {
					if (n.fx != null || n.fy != null) continue;
					n.vx = (n.vx ?? 0) + (c.cx - n.x) * pull;
					n.vy = (n.vy ?? 0) + (c.cy - n.y) * pull;
				}
			}
		}

		// 2. Strong blob-to-blob separation between distinct subjects.
		for (let i = 0; i < clusters.length; i++) {
			const a = clusters[i]!;
			for (let j = i + 1; j < clusters.length; j++) {
				const b = clusters[j]!;
				let dx = b.cx - a.cx;
				let dy = b.cy - a.cy;
				let dist = Math.hypot(dx, dy);
				if (dist < 1e-3) {
					const angle = (i * 1.61803398875 + j * 2.399963229728653) % (2 * Math.PI);
					dx = Math.cos(angle);
					dy = Math.sin(angle);
					dist = 1;
				}
				const ux = dx / dist;
				const uy = dy / dist;
				const minDist = a.radius + b.radius + GROUP_GAP;
				const softLimit = minDist * 2.2;
				let push = 0;
				if (dist < minDist) {
					push += ((minDist - dist) / minDist) * GROUP_OVERLAP_PUSH * strength * alpha;
				}
				if (dist < softLimit) {
					push += (1 - dist / softLimit) * GROUP_SOFT_PUSH * strength * alpha;
				}
				if (push <= 0) continue;
				const fx = ux * push;
				const fy = uy * push;
				for (const n of a.nodes) {
					if (n.fx != null || n.fy != null) continue;
					n.vx = (n.vx ?? 0) - fx;
					n.vy = (n.vy ?? 0) - fy;
				}
				for (const n of b.nodes) {
					if (n.fx != null || n.fy != null) continue;
					n.vx = (n.vx ?? 0) + fx;
					n.vy = (n.vy ?? 0) + fy;
				}
			}
		}

		// 3. Extra cross-group node repulsion so branches from one subject never poke into another subject's zone.
		if (simNodes.length <= CROSS_NODE_MAX_COUNT) {
			const crossRangeSq = CROSS_NODE_RANGE * CROSS_NODE_RANGE;
			const factor = CROSS_NODE_REPEL * strength * alpha;
			for (let i = 0; i < simNodes.length; i++) {
				const a = simNodes[i]!;
				const ga = nodeGroup.get(a.id);
				if (!ga) continue;
				const aPinned = a.fx != null || a.fy != null;
				for (let j = i + 1; j < simNodes.length; j++) {
					const b = simNodes[j]!;
					const gb = nodeGroup.get(b.id);
					if (!gb || ga === gb) continue;
					const bPinned = b.fx != null || b.fy != null;
					if (aPinned && bPinned) continue;
					const dx = b.x - a.x;
					const dy = b.y - a.y;
					const distSq = dx * dx + dy * dy;
					if (distSq >= crossRangeSq) continue;
					const dist = Math.sqrt(distSq) || 1;
					const impulse = (factor * (1 - dist / CROSS_NODE_RANGE)) / Math.max(dist, 24);
					const fx = (dx / dist) * impulse;
					const fy = (dy / dist) * impulse;
					if (!aPinned) {
						a.vx = (a.vx ?? 0) - fx;
						a.vy = (a.vy ?? 0) - fy;
					}
					if (!bPinned) {
						b.vx = (b.vx ?? 0) + fx;
						b.vy = (b.vy ?? 0) + fy;
					}
				}
			}
		}
	};

	force.initialize = (nodes: SimNode[]) => {
		simNodes = nodes;
	};
	return force;
}

/**
 * (Re)apply the Forces and node size of `config`; call restart() afterwards to animate.
 * When `isPartialSubset` is true (zoomed into a region while off-screen nodes are frozen),
 * global origin-pull (`forceX(0)` / `forceY(0)`) is disabled so zoomed clusters do not drift
 * toward `(0, 0)` against their pinned off-screen anchors.
 */
export function configureForces(
	simulation: GraphSimulation,
	links: SimLink[],
	config: GraphConfig,
	isPartialSubset = false,
	nodeGroup?: ReadonlyMap<string, string>,
): void {
	const degree = new Map<string, number>();
	for (const link of links) {
		degree.set(link.from, (degree.get(link.from) ?? 0) + 1);
		degree.set(link.to, (degree.get(link.to) ?? 0) + 1);
	}
	// d3's default link strength (1 / smaller degree) scaled by Obsidian's link force.
	const linkStrength = (link: SimLink) =>
		config.linkStrength / Math.max(1, Math.min(degree.get(link.from) ?? 1, degree.get(link.to) ?? 1));
	const centerPull = isPartialSubset ? 0 : config.centerStrength * CENTER_SCALE;
	const groupRepel = config.groupRepelStrength ?? OBSIDIAN_GRAPH_DEFAULTS.groupRepelStrength;
	simulation
		.force(
			"link",
			forceLink<SimNode, SimLink>(links)
				.id((n) => n.id)
				.distance(config.linkDistance)
				.strength(linkStrength),
		)
		.force("charge", forceManyBody<SimNode>().strength(-config.repelStrength * REPEL_SCALE))
		.force("x", forceX<SimNode>(0).strength(centerPull))
		.force("y", forceY<SimNode>(0).strength(centerPull))
		.force("collide", forceCollide<SimNode>((n) => n.node.r * config.nodeSizeMultiplier + COLLIDE_PADDING))
		.force(
			"subjectCluster",
			nodeGroup && nodeGroup.size > 0 && groupRepel > 0
				? createSubjectClusterForce(nodeGroup, groupRepel, config.nodeSizeMultiplier, isPartialSubset)
				: null,
		);
}

/**
 * Freeze mode helper: pins every node in place (`fx = x`, `fy = y`, zero velocity) EXCEPT nodes listed in `freeIds`
 * (typically the interacted node + its 1st-level connected neighbors).
 */
export function applyFreezeLocks(nodes: readonly SimNode[], freeIds?: ReadonlySet<string>): void {
	for (const node of nodes) {
		if (freeIds?.has(node.id)) {
			if (node.frozenPin) {
				node.frozenPin = false;
				if (!node.pinnedAnchor) {
					node.fx = null;
					node.fy = null;
				}
			}
		} else {
			node.frozenPin = true;
			node.fx = node.x;
			node.fy = node.y;
			node.vx = 0;
			node.vy = 0;
		}
	}
}

/** Releases all Freeze-mode pins while keeping off-screen boundary anchors untouched. */
export function clearFreezeLocks(nodes: readonly SimNode[]): void {
	for (const node of nodes) {
		if (!node.frozenPin) continue;
		node.frozenPin = false;
		if (!node.pinnedAnchor) {
			node.fx = null;
			node.fy = null;
		}
		node.vx = 0;
		node.vy = 0;
	}
}

/** Returns the set containing `centerId` and its direct 1-level connected neighbors. */
export function oneHopFreeSet(centerId: string, neighbours: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
	const set = new Set<string>([centerId]);
	const adj = neighbours.get(centerId);
	if (adj) {
		for (const id of adj) set.add(id);
	}
	return set;
}

/** Clamps a pointer release velocity vector to a safe upper speed so inertia feels crisp without flinging nodes away. */
export function clampReleaseVelocity(vx: number, vy: number, maxSpeed = 16): Point {
	const speed = Math.hypot(vx, vy);
	if (!Number.isFinite(speed) || speed === 0) return { x: 0, y: 0 };
	if (speed <= maxSpeed) return { x: vx, y: vy };
	const scale = maxSpeed / speed;
	return { x: vx * scale, y: vy * scale };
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

/** Force multiplier lost per hop away from a dragged node (depth d receives 0.5^d). */
export const DRAG_DEPTH_DECAY = 0.5;
/** Stop propagating drag displacement once the remaining depth factor drops below this threshold. */
export const DRAG_MIN_WEIGHT = 1e-4;

/**
 * BFS falloff weights for connected nodes when dragging `startId`:
 * depth 1 receives `decay` (0.5), depth 2 receives `decay^2` (0.25), depth d receives `decay^d`.
 * `startId` itself (depth 0, factor 1) is omitted, and disconnected nodes are absent.
 */
export function dragPropagationWeights(
	startId: string,
	neighbours: ReadonlyMap<string, ReadonlySet<string>>,
	decay = DRAG_DEPTH_DECAY,
	minWeight = DRAG_MIN_WEIGHT,
): Map<string, number> {
	const weights = new Map<string, number>();
	if (!(decay > 0) || !Number.isFinite(decay)) return weights;
	const visited = new Set<string>([startId]);
	const queue: Array<{ id: string; weight: number }> = [{ id: startId, weight: 1 }];
	for (let head = 0; head < queue.length; head++) {
		const { id, weight } = queue[head];
		const nextWeight = weight * decay;
		if (nextWeight < minWeight) continue;
		const adj = neighbours.get(id);
		if (!adj) continue;
		for (const nextId of adj) {
			if (visited.has(nextId)) continue;
			visited.add(nextId);
			weights.set(nextId, nextWeight);
			queue.push({ id: nextId, weight: nextWeight });
		}
	}
	return weights;
}

/**
 * Shifts connected nodes in proportion to their depth-decayed drag weight so graph clusters move together.
 * Respects viewport culling (`activeIds`) and skips pinned nodes / off-screen boundary anchors.
 */
export function applyDragPropagation(
	nodesById: ReadonlyMap<string, SimNode>,
	weights: ReadonlyMap<string, number>,
	dx: number,
	dy: number,
	activeIds?: ReadonlySet<string>,
): number {
	if (dx === 0 && dy === 0) return 0;
	let moved = 0;
	for (const [id, weight] of weights) {
		if (activeIds !== undefined && !activeIds.has(id)) continue;
		const node = nodesById.get(id);
		if (!node || node.pinnedAnchor || node.fx != null || node.fy != null) continue;
		node.x += dx * weight;
		node.y += dy * weight;
		moved++;
	}
	return moved;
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
