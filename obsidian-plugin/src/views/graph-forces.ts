// Fast zero-allocation flat-TypedArray + Spatial-Hash force engine for the study graph.
// Must not import "obsidian": unit-tested directly in Node.
// The config keys, defaults and slider ranges match Obsidian's graph view (`.obsidian/graph.json`).

import { parseNodeColors } from "./graph-colors";
import { isNodeInRect, NODE_TYPES } from "./graph-layout";
import type { GraphEdge, GraphLayout, GraphNode, NodeType, WorldRect } from "./graph-layout";

export interface GraphConfig {
	showAttachments: boolean;
	/** Show the shared materials (Nextcloud) of the subjects on the graph too. */
	showShared: boolean;
	/** Automatically replace groups of descendant nodes with proportionally larger parents to stay within `maxVisibleNodes`. */
	autoCollapseGroups: boolean;
	/** Target maximum number of nodes kept on screen via automatic parent collapsing to reduce lag. */
	maxVisibleNodes: number;
	/** Node types hidden by the legend's type chips (study graph only; not part of Obsidian's graph.json). */
	hiddenTypes: readonly NodeType[];
	/** Optional user-selected hex colors keyed by stable subject-scoped node key (inherited by uncolored descendants). */
	nodeColors: Record<string, string>;
	textFadeMultiplier: number;
	/** Maximum visual width (in px) for node text labels before truncating with an ellipsis. */
	maxTextWidth: number;
	nodeSizeMultiplier: number;
	lineSizeMultiplier: number;
	centerStrength: number;
	repelStrength: number;
	groupRepelStrength: number;
	linkStrength: number;
	linkDistance: number;
}

export type GraphSliderKey = Exclude<
	keyof GraphConfig,
	"showAttachments" | "showShared" | "autoCollapseGroups" | "hiddenTypes" | "nodeColors"
>;

export const OBSIDIAN_GRAPH_DEFAULTS: GraphConfig = {
	showAttachments: false,
	showShared: false,
	autoCollapseGroups: true,
	maxVisibleNodes: 80,
	hiddenTypes: [],
	nodeColors: {},
	textFadeMultiplier: 0,
	maxTextWidth: 140,
	nodeSizeMultiplier: 1,
	lineSizeMultiplier: 1,
	centerStrength: 0.518713248970312,
	repelStrength: 10,
	groupRepelStrength: 1.2,
	linkStrength: 1,
	linkDistance: 250,
};

export const GRAPH_SLIDERS: Record<GraphSliderKey, { label: string; min: number; max: number; step: number }> = {
	maxVisibleNodes: { label: "Max nodes on screen", min: 10, max: 400, step: 5 },
	textFadeMultiplier: { label: "Text fade threshold", min: -3, max: 3, step: 0.1 },
	maxTextWidth: { label: "Max text width", min: 60, max: 480, step: 10 },
	nodeSizeMultiplier: { label: "Node size", min: 0.1, max: 5, step: 0.01 },
	lineSizeMultiplier: { label: "Link thickness", min: 0.1, max: 5, step: 0.01 },
	centerStrength: { label: "Center force", min: 0, max: 1, step: 0.01 },
	repelStrength: { label: "Repel force", min: 0, max: 20, step: 0.01 },
	groupRepelStrength: { label: "Subject separation", min: 0, max: 3, step: 0.05 },
	linkStrength: { label: "Link force", min: 0, max: 1, step: 0.01 },
	linkDistance: { label: "Link distance", min: 30, max: 500, step: 1 },
};

export const DISPLAY_SLIDERS: readonly GraphSliderKey[] = [
	"maxVisibleNodes",
	"nodeSizeMultiplier",
	"lineSizeMultiplier",
];
export const TEXT_SLIDERS: readonly GraphSliderKey[] = [
	"textFadeMultiplier",
	"maxTextWidth",
];
export const FORCE_SLIDERS: readonly GraphSliderKey[] = [
	"centerStrength",
	"repelStrength",
	"groupRepelStrength",
	"linkStrength",
	"linkDistance",
];

/** Approximate character budget for a label constrained to `maxTextWidth` pixels. */
export function maxCharsForTextWidth(maxTextWidth: number): number {
	return Math.max(4, Math.round(maxTextWidth / 7.5));
}

/** Keep the known keys of a graph.json (or saved settings) object, clamped to the slider ranges. */
export function parseGraphConfig(raw: unknown): Partial<GraphConfig> {
	if (typeof raw !== "object" || raw === null) return {};
	const source = raw as Record<string, unknown>;
	const config: Partial<GraphConfig> = {};
	for (const key of ["showAttachments", "showShared", "autoCollapseGroups"] as const) {
		const value = source[key];
		if (typeof value === "boolean") config[key] = value;
	}
	if (Array.isArray(source.hiddenTypes)) {
		config.hiddenTypes = NODE_TYPES.filter((t) => (source.hiddenTypes as unknown[]).includes(t));
	}
	if (typeof source.nodeColors === "object" && source.nodeColors !== null && !Array.isArray(source.nodeColors)) {
		config.nodeColors = parseNodeColors(source.nodeColors);
	}
	for (const key of Object.keys(GRAPH_SLIDERS) as GraphSliderKey[]) {
		const value = source[key];
		const { min, max } = GRAPH_SLIDERS[key];
		if (typeof value === "number" && Number.isFinite(value)) config[key] = Math.min(max, Math.max(min, value));
	}
	return config;
}

// Force constants tuned so Obsidian's slider ranges settle cleanly with our fast spatial-hash engine.
export const REPEL_SCALE = 30;
export const CENTER_SCALE = 0.1;
export const COLLIDE_PADDING = 6;
/** Ticks run before the first paint: shape is already ~94% settled so Fit holds while the rest eases in. */
export const WARMUP_TICKS = 60;
const SIM_ALPHA_MIN = 0.006;
const SIM_ALPHA_DECAY = 0.045;
const DEFAULT_VELOCITY_DECAY = 0.4;
const COLLIDE_POS_STRENGTH = 0.55;
const COLLIDE_VEL_STRENGTH = 0.35;
/** Stop the live rAF loop early when alphaTarget == 0 and max node displacement falls under 0.18 px/frame. */
const SLEEP_MAX_MOVE_SQ = 0.18 * 0.18;
const SLEEP_ALPHA_THRESHOLD = 0.12;
/** The live loop steps this often on every display, so a 144 Hz screen does not play the layout 2.4 times faster. */
const STEP_MS = 1000 / 60;
const GROUP_GAP = 140;
/** Two subjects push each other softly up to this multiple of the distance at which they touch. */
const SUBJECT_SOFT_FACTOR = 1.35;
/** A group's circle: at least this big, and this much wider than its outermost node. */
export const GROUP_MIN_RADIUS = 48;
export const GROUP_PADDING = 24;
const GROUP_COHESION_SCALE = 0.065;
const GROUP_OVERLAP_PUSH = 26;
const GROUP_SOFT_PUSH = 7;

const groupDistance = (r1: number, r2: number, sizeMultiplier: number): number =>
	r1 + r2 + GROUP_GAP * Math.max(0.75, Math.min(1.5, sizeMultiplier));

/** Distance between the centres of two subjects from which on neither moves the other. */
export const subjectDistance = (r1: number, r2: number, sizeMultiplier: number): number =>
	SUBJECT_SOFT_FACTOR * groupDistance(r1, r2, sizeMultiplier);

export interface SimNode {
	id: string;
	node: GraphNode;
	index?: number;
	x: number;
	y: number;
	vx?: number;
	vy?: number;
	fx?: number | null;
	fy?: number | null;
	/** True when temporarily pinned (`fx`/`fy`) solely because this node is an off-screen 1-hop boundary anchor. */
	pinnedAnchor?: boolean;
	/** True when pinned in place by Freeze mode (unfrozen only when directly interacted or 1-level child). */
	frozenPin?: boolean;
	/** True after the user dropped the node here: the layout works around it. */
	held?: boolean;
}

export interface SimLink {
	id: string;
	from: string;
	to: string;
	source: string | SimNode;
	target: string | SimNode;
	index?: number;
}

export interface Point {
	x: number;
	y: number;
}

export interface ActiveSimSubset {
	/** Nodes passed to the simulation: on-screen nodes plus temporarily pinned 1-hop boundary anchors. */
	nodes: SimNode[];
	/** Edges incident to at least one on-screen node. */
	links: SimLink[];
	/** Ids of nodes actually inside `rect` (or currently dragged). */
	onScreenIds: Set<string>;
}

export interface ForceOptions {
	/**
	 * When true (overall / multi-subject graph), each subject has its own isolated gravity
	 * (pulling only its own items toward its own center) and per-subject repulsion, instead of a
	 * global origin gravity pulling all subjects together.
	 */
	multiSubject?: boolean;
}

export interface GraphSimulation {
	nodes(): SimNode[];
	nodes(next: SimNode[]): this;
	alpha(): number;
	alpha(value: number): this;
	alphaMin(): number;
	alphaMin(value: number): this;
	alphaDecay(): number;
	alphaDecay(value: number): this;
	alphaTarget(): number;
	alphaTarget(value: number): this;
	velocityDecay(): number;
	velocityDecay(value: number): this;
	tick(iterations?: number): this;
	restart(): this;
	stop(): this;
	isRunning(): boolean;
	on(event: "tick" | "end", handler: (() => void) | null): this;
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

// Forward half-neighborhood offsets for exact 3x3 cell checks (visits each adjacent cell pair once).
const NEAR_OX = new Int32Array([1, -1, 0, 1]);
const NEAR_OY = new Int32Array([0, 1, 1, 1]);

function buildForwardRingOffsets(minRing: number, maxRing: number): { ox: Int32Array; oy: Int32Array } {
	const oxList: number[] = [];
	const oyList: number[] = [];
	for (let oy = 0; oy <= maxRing; oy++) {
		const xStart = oy === 0 ? minRing : -maxRing;
		for (let ox = xStart; ox <= maxRing; ox++) {
			const ring = Math.max(Math.abs(ox), oy);
			if (ring < minRing || ring > maxRing) continue;
			oxList.push(ox);
			oyList.push(oy);
		}
	}
	return { ox: new Int32Array(oxList), oy: new Int32Array(oyList) };
}

// Precomputed forward half-ring offsets for O(C) cell-to-cell monopole repulsion.
const FAR_RING_3 = buildForwardRingOffsets(2, 3);
const FAR_RING_4 = buildForwardRingOffsets(2, 4);

function nextPow2(value: number): number {
	let p = 64;
	while (p < value) p <<= 1;
	return p;
}

function deterministicAngle(a: number, b: number): number {
	return (((Math.imul(a + 1, 2654435761) ^ Math.imul(b + 1, 2246822519)) >>> 0) % 1024) * ((Math.PI * 2) / 1024);
}

function hasMultipleSubjectGroups(nodes: readonly SimNode[]): boolean {
	let first: string | undefined;
	for (let i = 0; i < nodes.length; i++) {
		const sg = nodes[i]!.node.subjectGroup;
		if (!sg) continue;
		if (first === undefined) first = sg;
		else if (sg !== first) return true;
	}
	return false;
}

function effectiveGroupMap(
	nodes: readonly SimNode[],
	nodeGroup?: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> | undefined {
	if (nodeGroup && nodeGroup.size > 0) return nodeGroup;
	let map: Map<string, string> | undefined;
	for (let i = 0; i < nodes.length; i++) {
		const n = nodes[i]!;
		const sg = n.node.subjectGroup;
		if (!sg) continue;
		if (!map) map = new Map();
		map.set(n.id, sg);
	}
	return map;
}

/**
 * High-speed flat-TypedArray force simulation:
 * - Zero per-tick heap allocations (all arrays reused across ticks & rebinds).
 * - Single open-addressed Spatial Hash Grid with O(1) generational stamp clearing handles BOTH
 *   exact 3x3 circle collision and near-field repulsion in one half-neighborhood pass, plus
 *   O(C) cell-to-cell monopole repulsion for medium/far range.
 * - Flat CSR typed arrays for O(G^2 + N) subject-scoped gravity & blob separation.
 * - Direct single-rAF animation loop with kinetic auto-sleep when visually settled.
 */
class FastSimulation implements GraphSimulation {
	private simNodes: SimNode[] = [];
	private _alpha = 1;
	private _alphaMin = SIM_ALPHA_MIN;
	private _alphaDecay = SIM_ALPHA_DECAY;
	private _alphaTarget = 0;
	private _velocityDecay = DEFAULT_VELOCITY_DECAY;

	private rafId: number | null = null;
	private running = false;
	private tickHandler: (() => void) | null = null;
	private endHandler: (() => void) | null = null;

	// Reusable per-node flat SoA buffers (grow-only, zero per-tick alloc).
	private nodeCap = 0;
	private px = new Float64Array(0);
	private py = new Float64Array(0);
	private vx = new Float64Array(0);
	private vy = new Float64Array(0);
	private rad = new Float64Array(0);
	private pinned = new Uint8Array(0);
	private groupIdx = new Int32Array(0);
	private nodeNext = new Int32Array(0);

	// Reusable spatial hash grid buffers (O(1) clear via generational `gridStamp`).
	private hashCap = 0;
	private hashMask = 0;
	private hashStamp = new Int32Array(0);
	private hashSlot = new Int32Array(0);
	private gridStamp = 1;
	private cellGx = new Int32Array(0);
	private cellGy = new Int32Array(0);
	private cellHead = new Int32Array(0);
	private cellCount = new Int32Array(0);
	private cellSumX = new Float64Array(0);
	private cellSumY = new Float64Array(0);
	private cellCx = new Float64Array(0);
	private cellCy = new Float64Array(0);
	private cellFx = new Float64Array(0);
	private cellFy = new Float64Array(0);
	private cellGroup = new Int32Array(0);

	// Pre-indexed link arrays.
	private linkCount = 0;
	private linkCap = 0;
	private linkSrc = new Int32Array(0);
	private linkTgt = new Int32Array(0);
	private linkDist = new Float64Array(0);
	private linkStr = new Float64Array(0);
	private linkBias = new Float64Array(0);

	// Pre-indexed CSR group arrays for subject gravity + O(G^2 + N) blob separation.
	private groupCount = 0;
	private groupCap = 0;
	private groupOffsets = new Int32Array(0);
	private groupMembers = new Int32Array(0);
	private groupHasPinned = new Uint8Array(0);
	private groupCx = new Float64Array(0);
	private groupCy = new Float64Array(0);
	private groupRad = new Float64Array(0);
	private groupPushX = new Float64Array(0);
	private groupPushY = new Float64Array(0);

	// Cached force parameters from `configure`.
	private sizeMultiplier = 1;
	private cellSize = 140;
	private repelStrength = OBSIDIAN_GRAPH_DEFAULTS.repelStrength;
	private chargeDistMaxSq = 1000 * 1000;
	private useFarRing4 = false;
	private centerStrength = OBSIDIAN_GRAPH_DEFAULTS.centerStrength;
	private centerPull = OBSIDIAN_GRAPH_DEFAULTS.centerStrength * CENTER_SCALE;
	private groupRepel = OBSIDIAN_GRAPH_DEFAULTS.groupRepelStrength;
	private isPartialSubset = false;
	private multiSubject = false;

	constructor(nodes: SimNode[]) {
		this.nodes(nodes);
	}

	nodes(): SimNode[];
	nodes(next: SimNode[]): this;
	nodes(next?: SimNode[]): SimNode[] | this {
		if (next === undefined) return this.simNodes;
		this.simNodes = next;
		const n = next.length;
		for (let i = 0; i < n; i++) {
			const node = next[i]!;
			node.index = i;
			if (node.vx === undefined) node.vx = 0;
			if (node.vy === undefined) node.vy = 0;
		}
		this.ensureNodeCapacity(n);
		return this;
	}

	alpha(): number;
	alpha(value: number): this;
	alpha(value?: number): number | this {
		if (value === undefined) return this._alpha;
		this._alpha = value;
		return this;
	}

	alphaMin(): number;
	alphaMin(value: number): this;
	alphaMin(value?: number): number | this {
		if (value === undefined) return this._alphaMin;
		this._alphaMin = value;
		return this;
	}

	alphaDecay(): number;
	alphaDecay(value: number): this;
	alphaDecay(value?: number): number | this {
		if (value === undefined) return this._alphaDecay;
		this._alphaDecay = value;
		return this;
	}

	alphaTarget(): number;
	alphaTarget(value: number): this;
	alphaTarget(value?: number): number | this {
		if (value === undefined) return this._alphaTarget;
		this._alphaTarget = value;
		return this;
	}

	velocityDecay(): number;
	velocityDecay(value: number): this;
	velocityDecay(value?: number): number | this {
		if (value === undefined) return this._velocityDecay;
		this._velocityDecay = value;
		return this;
	}

	on(event: "tick" | "end", handler: (() => void) | null): this {
		if (event === "tick") this.tickHandler = handler;
		else this.endHandler = handler;
		return this;
	}

	restart(): this {
		if (this.running) return this;
		if (typeof requestAnimationFrame !== "function") return this;
		this.running = true;
		let last: number | null = null;
		let due = STEP_MS;
		const step = (now: number): void => {
			if (!this.running) return;
			due += last === null ? 0 : now - last;
			last = now;
			// 1 ms early is fine: frame times are not exact.
			if (due < STEP_MS - 1) {
				this.rafId = requestAnimationFrame(step);
				return;
			}
			due = Math.min(due - STEP_MS, STEP_MS);
			this.rafId = null;
			const maxMoveSq = this.stepLiveFrame();
			this.tickHandler?.();
			if (!this.running) return;
			const settledByAlpha = this._alpha < this._alphaMin;
			const settledByEnergy =
				this._alphaTarget === 0 && this._alpha < SLEEP_ALPHA_THRESHOLD && maxMoveSq < SLEEP_MAX_MOVE_SQ;
			if (settledByAlpha || settledByEnergy) {
				this.running = false;
				this.endHandler?.();
				return;
			}
			this.rafId = requestAnimationFrame(step);
		};
		this.rafId = requestAnimationFrame(step);
		return this;
	}

	stop(): this {
		this.running = false;
		if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(this.rafId);
		}
		this.rafId = null;
		return this;
	}

	isRunning(): boolean {
		return this.running;
	}

	tick(iterations = 1): this {
		const count = Math.max(0, Math.floor(iterations));
		if (count === 0) return this;
		const n = this.simNodes.length;
		if (n === 0) return this;
		this.pullFromNodes();
		for (let k = 0; k < count; k++) {
			this._alpha += (this._alphaTarget - this._alpha) * this._alphaDecay;
			this.stepCore(this._alpha);
		}
		this.pushToNodes();
		return this;
	}

	/** Configures flat TypedArray structures for links, radii, and groups (called on setup/rebind only). */
	configure(
		links: SimLink[],
		config: GraphConfig,
		isPartialSubset = false,
		nodeGroup?: ReadonlyMap<string, string>,
		options?: ForceOptions,
	): void {
		const nodes = this.simNodes;
		const n = nodes.length;
		this.ensureNodeCapacity(n);

		const groups = effectiveGroupMap(nodes, nodeGroup);
		this.multiSubject = (options?.multiSubject ?? hasMultipleSubjectGroups(nodes)) && groups !== undefined && groups.size > 0;
		this.isPartialSubset = isPartialSubset;
		this.sizeMultiplier = config.nodeSizeMultiplier;
		this.repelStrength = config.repelStrength;
		this.centerStrength = config.centerStrength;
		this.centerPull = isPartialSubset ? 0 : config.centerStrength * CENTER_SCALE;
		this.groupRepel = config.groupRepelStrength ?? OBSIDIAN_GRAPH_DEFAULTS.groupRepelStrength;

		// Precompute per-node collision radii and map node id -> index.
		const idToIdx = new Map<string, number>();
		let maxRad = 20;
		for (let i = 0; i < n; i++) {
			const node = nodes[i]!;
			idToIdx.set(node.id, i);
			const r = node.node.r * this.sizeMultiplier + COLLIDE_PADDING;
			this.rad[i] = r;
			if (r > maxRad) maxRad = r;
		}

		// Spatial hash cell size guarantees any two colliding disks (r_i + r_j <= 2*maxRad) sit within +-1 cell,
		// while keeping active cell counts low so FAR_RING_3 covers ~450-560px with only 20 forward probes.
		this.cellSize = Math.max(112, maxRad * 2.2);
		const chargeDistMax = Math.max(480, config.linkDistance * 2.2);
		this.chargeDistMaxSq = chargeDistMax * chargeDistMax;
		this.useFarRing4 = chargeDistMax > this.cellSize * 4.2;

		// Build flat link arrays with degree-weighted bias matching d3-force's link strength.
		const deg = new Int32Array(n);
		let validLinks = 0;
		for (let i = 0; i < links.length; i++) {
			const link = links[i]!;
			const si = idToIdx.get(link.from);
			const ti = idToIdx.get(link.to);
			if (si === undefined || ti === undefined) continue;
			deg[si] = deg[si]! + 1;
			deg[ti] = deg[ti]! + 1;
			validLinks++;
		}
		this.ensureLinkCapacity(validLinks);
		let li = 0;
		for (let i = 0; i < links.length; i++) {
			const link = links[i]!;
			const si = idToIdx.get(link.from);
			const ti = idToIdx.get(link.to);
			if (si === undefined || ti === undefined) continue;
			const sNode = nodes[si]!;
			const tNode = nodes[ti]!;
			link.source = sNode;
			link.target = tNode;
			link.index = li;
			this.linkSrc[li] = si;
			this.linkTgt[li] = ti;
			const minSpan = (sNode.node.r + tNode.node.r) * this.sizeMultiplier + COLLIDE_PADDING * 2 + 12;
			this.linkDist[li] = minSpan > config.linkDistance ? minSpan : config.linkDistance;
			const ds = deg[si]!;
			const dt = deg[ti]!;
			this.linkStr[li] = config.linkStrength / Math.max(1, ds < dt ? ds : dt);
			this.linkBias[li] = ds / (ds + dt);
			li++;
		}
		this.linkCount = li;

		// Build flat CSR group arrays for subject-scoped gravity & O(G^2 + N) blob separation.
		if (!groups || groups.size === 0) {
			this.groupCount = 0;
			for (let i = 0; i < n; i++) this.groupIdx[i] = -1;
			return;
		}

		const groupKeyToIdx = new Map<string, number>();
		const buckets: number[][] = [];
		for (let i = 0; i < n; i++) {
			const gid = groups.get(nodes[i]!.id);
			if (!gid) {
				this.groupIdx[i] = -1;
				continue;
			}
			let g = groupKeyToIdx.get(gid);
			if (g === undefined) {
				g = buckets.length;
				groupKeyToIdx.set(gid, g);
				buckets.push([]);
			}
			this.groupIdx[i] = g;
			buckets[g]!.push(i);
		}

		const gCount = buckets.length;
		this.groupCount = gCount;
		this.ensureGroupCapacity(gCount, n);
		let offset = 0;
		for (let g = 0; g < gCount; g++) {
			this.groupOffsets[g] = offset;
			const list = buckets[g]!;
			let hasPinned = 0;
			for (let k = 0; k < list.length; k++) {
				const idx = list[k]!;
				this.groupMembers[offset++] = idx;
				if (nodes[idx]!.pinnedAnchor) hasPinned = 1;
			}
			this.groupHasPinned[g] = hasPinned;
		}
		this.groupOffsets[gCount] = offset;
	}

	private ensureNodeCapacity(n: number): void {
		if (n > this.nodeCap) {
			const cap = Math.max(64, n + (n >> 1));
			this.nodeCap = cap;
			this.px = new Float64Array(cap);
			this.py = new Float64Array(cap);
			this.vx = new Float64Array(cap);
			this.vy = new Float64Array(cap);
			this.rad = new Float64Array(cap);
			this.pinned = new Uint8Array(cap);
			this.groupIdx = new Int32Array(cap);
			this.nodeNext = new Int32Array(cap);
			this.cellGx = new Int32Array(cap);
			this.cellGy = new Int32Array(cap);
			this.cellHead = new Int32Array(cap);
			this.cellCount = new Int32Array(cap);
			this.cellSumX = new Float64Array(cap);
			this.cellSumY = new Float64Array(cap);
			this.cellCx = new Float64Array(cap);
			this.cellCy = new Float64Array(cap);
			this.cellFx = new Float64Array(cap);
			this.cellFy = new Float64Array(cap);
			this.cellGroup = new Int32Array(cap);
		}
		const neededHash = nextPow2(Math.max(64, n * 4));
		if (neededHash > this.hashCap) {
			this.hashCap = neededHash;
			this.hashMask = neededHash - 1;
			this.hashStamp = new Int32Array(neededHash);
			this.hashSlot = new Int32Array(neededHash);
			this.gridStamp = 1;
		}
	}

	private ensureLinkCapacity(m: number): void {
		if (m <= this.linkCap) return;
		const cap = Math.max(64, m + (m >> 1));
		this.linkCap = cap;
		this.linkSrc = new Int32Array(cap);
		this.linkTgt = new Int32Array(cap);
		this.linkDist = new Float64Array(cap);
		this.linkStr = new Float64Array(cap);
		this.linkBias = new Float64Array(cap);
	}

	private ensureGroupCapacity(gCount: number, memberCount: number): void {
		if (gCount + 1 > this.groupCap) {
			const cap = Math.max(16, gCount + 8);
			this.groupCap = cap;
			this.groupOffsets = new Int32Array(cap);
			this.groupHasPinned = new Uint8Array(cap);
			this.groupCx = new Float64Array(cap);
			this.groupCy = new Float64Array(cap);
			this.groupRad = new Float64Array(cap);
			this.groupPushX = new Float64Array(cap);
			this.groupPushY = new Float64Array(cap);
		}
		if (memberCount > this.groupMembers.length) {
			this.groupMembers = new Int32Array(Math.max(64, memberCount + (memberCount >> 1)));
		}
	}

	private pullFromNodes(): void {
		const nodes = this.simNodes;
		const n = nodes.length;
		const px = this.px;
		const py = this.py;
		const vx = this.vx;
		const vy = this.vy;
		const pinned = this.pinned;
		for (let i = 0; i < n; i++) {
			const node = nodes[i]!;
			if (node.fx != null || node.fy != null) {
				pinned[i] = 1;
				px[i] = node.fx != null ? node.fx : node.x;
				py[i] = node.fy != null ? node.fy : node.y;
				vx[i] = 0;
				vy[i] = 0;
			} else {
				pinned[i] = 0;
				px[i] = node.x;
				py[i] = node.y;
				vx[i] = node.vx ?? 0;
				vy[i] = node.vy ?? 0;
			}
		}
	}

	private pushToNodes(): void {
		const nodes = this.simNodes;
		const n = nodes.length;
		const px = this.px;
		const py = this.py;
		const vx = this.vx;
		const vy = this.vy;
		for (let i = 0; i < n; i++) {
			const node = nodes[i]!;
			node.x = px[i]!;
			node.y = py[i]!;
			node.vx = vx[i]!;
			node.vy = vy[i]!;
		}
	}

	private stepLiveFrame(): number {
		const n = this.simNodes.length;
		if (n === 0) return 0;
		this.pullFromNodes();
		this._alpha += (this._alphaTarget - this._alpha) * this._alphaDecay;
		const maxMoveSq = this.stepCore(this._alpha);
		this.pushToNodes();
		return maxMoveSq;
	}

	private lookupCell(gx: number, gy: number, stamp: number): number {
		const hashStamp = this.hashStamp;
		const hashSlot = this.hashSlot;
		const cellGx = this.cellGx;
		const cellGy = this.cellGy;
		const mask = this.hashMask;
		let h = (Math.imul(gx, 73856093) ^ Math.imul(gy, 19349663)) & mask;
		while (hashStamp[h] === stamp) {
			const s = hashSlot[h]!;
			if (cellGx[s] === gx && cellGy[s] === gy) return s;
			h = (h + 1) & mask;
		}
		return -1;
	}

	private applyFarCellPair(c1: number, c2: number, chargeAlpha: number, distMaxSq: number): void {
		const cellGroup = this.cellGroup;
		if (this.multiSubject) {
			const g1 = cellGroup[c1]!;
			const g2 = cellGroup[c2]!;
			if (g1 >= 0 && g2 >= 0 && g1 !== g2) return;
			if (g1 === -2 || g2 === -2) {
				// Rare mixed-subject cell fallback: exact same-subject repulsion only (capped for overcrowded cells).
				const px = this.px;
				const py = this.py;
				const vx = this.vx;
				const vy = this.vy;
				const pinned = this.pinned;
				const groupIdx = this.groupIdx;
				const nodeNext = this.nodeNext;
				const head2 = this.cellHead[c2]!;
				let iChecked = 0;
				for (let i = this.cellHead[c1]!; i !== -1 && iChecked < 24; i = nodeNext[i]!, iChecked++) {
					const gi = groupIdx[i]!;
					let jChecked = 0;
					for (let j = head2; j !== -1 && jChecked < 24; j = nodeNext[j]!, jChecked++) {
						if (gi !== groupIdx[j]!) continue;
						const dx = px[j]! - px[i]!;
						const dy = py[j]! - py[i]!;
						const d2 = dx * dx + dy * dy;
						if (d2 >= distMaxSq || d2 < 1e-6) continue;
						const f = chargeAlpha / d2;
						if (!pinned[i]) {
							vx[i] = vx[i]! - dx * f;
							vy[i] = vy[i]! - dy * f;
						}
						if (!pinned[j]) {
							vx[j] = vx[j]! + dx * f;
							vy[j] = vy[j]! + dy * f;
						}
					}
				}
				return;
			}
		}
		const dx = this.cellCx[c2]! - this.cellCx[c1]!;
		const dy = this.cellCy[c2]! - this.cellCy[c1]!;
		const d2 = dx * dx + dy * dy;
		if (d2 >= distMaxSq || d2 < 1) return;
		const f = chargeAlpha / d2;
		const fx = dx * f;
		const fy = dy * f;
		const cnt2 = this.cellCount[c2]!;
		const cnt1 = this.cellCount[c1]!;
		this.cellFx[c1] = this.cellFx[c1]! - fx * cnt2;
		this.cellFy[c1] = this.cellFy[c1]! - fy * cnt2;
		this.cellFx[c2] = this.cellFx[c2]! + fx * cnt1;
		this.cellFy[c2] = this.cellFy[c2]! + fy * cnt1;
	}

	private stepCore(alpha: number): number {
		const n = this.simNodes.length;
		const px = this.px;
		const py = this.py;
		const vx = this.vx;
		const vy = this.vy;
		const rad = this.rad;
		const pinned = this.pinned;
		const groupIdx = this.groupIdx;
		const multiSubject = this.multiSubject;

		// 1. Spatial hash build + exact 3x3 repulsion/collision + O(C) far-field monopole repulsion.
		if (n > 1) {
			let stamp = ++this.gridStamp;
			if (stamp >= 0x7ffffff0) {
				this.hashStamp.fill(0);
				stamp = this.gridStamp = 1;
			}
			const hashStamp = this.hashStamp;
			const hashSlot = this.hashSlot;
			const mask = this.hashMask;
			const cellGx = this.cellGx;
			const cellGy = this.cellGy;
			const cellHead = this.cellHead;
			const cellCount = this.cellCount;
			const cellSumX = this.cellSumX;
			const cellSumY = this.cellSumY;
			const cellCx = this.cellCx;
			const cellCy = this.cellCy;
			const cellFx = this.cellFx;
			const cellFy = this.cellFy;
			const cellGroup = this.cellGroup;
			const nodeNext = this.nodeNext;
			const invCell = 1 / this.cellSize;

			let activeCells = 0;
			for (let i = 0; i < n; i++) {
				const x = px[i]!;
				const y = py[i]!;
				const gx = Math.floor(x * invCell) | 0;
				const gy = Math.floor(y * invCell) | 0;
				let h = (Math.imul(gx, 73856093) ^ Math.imul(gy, 19349663)) & mask;
				let slot = -1;
				while (hashStamp[h] === stamp) {
					const s = hashSlot[h]!;
					if (cellGx[s] === gx && cellGy[s] === gy) {
						slot = s;
						break;
					}
					h = (h + 1) & mask;
				}
				if (slot === -1) {
					slot = activeCells++;
					hashStamp[h] = stamp;
					hashSlot[h] = slot;
					cellGx[slot] = gx;
					cellGy[slot] = gy;
					cellHead[slot] = i;
					cellCount[slot] = 1;
					cellSumX[slot] = x;
					cellSumY[slot] = y;
					cellFx[slot] = 0;
					cellFy[slot] = 0;
					cellGroup[slot] = groupIdx[i]!;
					nodeNext[i] = -1;
				} else {
					nodeNext[i] = cellHead[slot]!;
					cellHead[slot] = i;
					cellCount[slot] = cellCount[slot]! + 1;
					cellSumX[slot] = cellSumX[slot]! + x;
					cellSumY[slot] = cellSumY[slot]! + y;
					if (cellGroup[slot] !== groupIdx[i]!) cellGroup[slot] = -2;
				}
			}

			for (let c = 0; c < activeCells; c++) {
				const inv = 1 / cellCount[c]!;
				cellCx[c] = cellSumX[c]! * inv;
				cellCy[c] = cellSumY[c]! * inv;
			}

			const chargeAlpha = this.repelStrength * REPEL_SCALE * alpha;
			const hasCharge = chargeAlpha > 0;
			const distMaxSq = this.chargeDistMaxSq;

			// 1a. Exact near-field pairwise repulsion + circle collision (same cell + 4 forward neighbor cells).
			// Overcrowded cells (> 24 nodes packed into one cell during initial burst/spawn) use an O(K) radial
			// expansion + bounded local collision window so worst-case dense hubs never go O(N^2).
			const MAX_EXACT_CELL_NODES = 16;
			const MAX_EXACT_PAIR_PRODUCT = 224;
			for (let c = 0; c < activeCells; c++) {
				const head = cellHead[c]!;
				const cnt = cellCount[c]!;

				if (cnt <= MAX_EXACT_CELL_NODES) {
					// Normal cell: exact all-pairs repulsion & circle collision within cell `c`.
					for (let i = head; i !== -1; i = nodeNext[i]!) {
						const xi = px[i]!;
						const yi = py[i]!;
						const ri = rad[i]!;
						const pi = pinned[i]!;
						const gi = groupIdx[i]!;
						for (let j = nodeNext[i]!; j !== -1; j = nodeNext[j]!) {
							let dx = px[j]! - xi;
							let dy = py[j]! - yi;
							let d2 = dx * dx + dy * dy;
							if (hasCharge && d2 < distMaxSq && (!multiSubject || gi === groupIdx[j]!)) {
								if (d2 < 1e-6) {
									const ang = deterministicAngle(i, j);
									dx = Math.cos(ang) * 1e-3;
									dy = Math.sin(ang) * 1e-3;
									d2 = 1e-6;
								}
								const f = chargeAlpha / (d2 < 1 ? 1 : d2);
								const fx = dx * f;
								const fy = dy * f;
								if (!pi) {
									vx[i] = vx[i]! - fx;
									vy[i] = vy[i]! - fy;
								}
								if (!pinned[j]) {
									vx[j] = vx[j]! + fx;
									vy[j] = vy[j]! + fy;
								}
							}
							const rj = rad[j]!;
							const minR = ri + rj;
							if (d2 < minR * minR) {
								if (d2 < 1e-6) {
									const ang = deterministicAngle(i, j);
									dx = Math.cos(ang) * 1e-3;
									dy = Math.sin(ang) * 1e-3;
									d2 = 1e-6;
								}
								const d = Math.sqrt(d2);
								const overlap = (minR - d) / d;
								const r2i = ri * ri;
								const r2j = rj * rj;
								const wi = r2j / (r2i + r2j);
								const wj = 1 - wi;
								const posScale = overlap * COLLIDE_POS_STRENGTH;
								const velScale = overlap * COLLIDE_VEL_STRENGTH;
								if (!pi) {
									px[i] = px[i]! - dx * posScale * wi;
									py[i] = py[i]! - dy * posScale * wi;
									vx[i] = vx[i]! - dx * velScale * wi;
									vy[i] = vy[i]! - dy * velScale * wi;
								}
								if (!pinned[j]) {
									px[j] = px[j]! + dx * posScale * wj;
									py[j] = py[j]! + dy * posScale * wj;
									vx[j] = vx[j]! + dx * velScale * wj;
									vy[j] = vy[j]! + dy * velScale * wj;
								}
							}
						}
					}
				} else {
					// Overcrowded cell O(K) burst: radial push from cell centroid + 8-peer local collision window.
					const cx = cellCx[c]!;
					const cy = cellCy[c]!;
					const pureGroup = !multiSubject || cellGroup[c]! >= 0;
					const peerScale = pureGroup ? (cnt - 1) / 8 : 1;
					const burstCharge = pureGroup && hasCharge ? chargeAlpha * Math.min(cnt - 1, 32) : 0;
					for (let i = head; i !== -1; i = nodeNext[i]!) {
						const xi = px[i]!;
						const yi = py[i]!;
						const ri = rad[i]!;
						const pi = pinned[i]!;
						const gi = groupIdx[i]!;
						if (!pi && burstCharge > 0) {
							let dx = xi - cx;
							let dy = yi - cy;
							let d2 = dx * dx + dy * dy;
							if (d2 < 1) {
								const ang = deterministicAngle(i, c + 17);
								dx = Math.cos(ang);
								dy = Math.sin(ang);
								d2 = 1;
							}
							const f = burstCharge / Math.max(400, d2);
							vx[i] = vx[i]! + dx * f;
							vy[i] = vy[i]! + dy * f;
						}
						let checked = 0;
						for (let j = nodeNext[i]!; j !== -1 && checked < 8; j = nodeNext[j]!, checked++) {
							let dx = px[j]! - xi;
							let dy = py[j]! - yi;
							let d2 = dx * dx + dy * dy;
							if (hasCharge && !pureGroup && d2 < distMaxSq && gi === groupIdx[j]!) {
								if (d2 < 1e-6) {
									const ang = deterministicAngle(i, j);
									dx = Math.cos(ang) * 1e-3;
									dy = Math.sin(ang) * 1e-3;
									d2 = 1e-6;
								}
								const f = (chargeAlpha * peerScale) / (d2 < 1 ? 1 : d2);
								if (!pi) {
									vx[i] = vx[i]! - dx * f;
									vy[i] = vy[i]! - dy * f;
								}
								if (!pinned[j]) {
									vx[j] = vx[j]! + dx * f;
									vy[j] = vy[j]! + dy * f;
								}
							}
							const rj = rad[j]!;
							const minR = ri + rj;
							if (d2 < minR * minR) {
								if (d2 < 1e-6) {
									const ang = deterministicAngle(i, j);
									dx = Math.cos(ang) * 1e-3;
									dy = Math.sin(ang) * 1e-3;
									d2 = 1e-6;
								}
								const d = Math.sqrt(d2);
								const overlap = (minR - d) / d;
								const r2i = ri * ri;
								const r2j = rj * rj;
								const wi = r2j / (r2i + r2j);
								const wj = 1 - wi;
								const posScale = overlap * COLLIDE_POS_STRENGTH;
								const velScale = overlap * COLLIDE_VEL_STRENGTH;
								if (!pi) {
									px[i] = px[i]! - dx * posScale * wi;
									py[i] = py[i]! - dy * posScale * wi;
									vx[i] = vx[i]! - dx * velScale * wi;
									vy[i] = vy[i]! - dy * velScale * wi;
								}
								if (!pinned[j]) {
									px[j] = px[j]! + dx * posScale * wj;
									py[j] = py[j]! + dy * posScale * wj;
									vx[j] = vx[j]! + dx * velScale * wj;
									vy[j] = vy[j]! + dy * velScale * wj;
								}
							}
						}
					}
				}

				// Pairs between cell `c` and its 4 forward adjacent cells.
				const gx = cellGx[c]!;
				const gy = cellGy[c]!;
				for (let dir = 0; dir < 4; dir++) {
					const c2 = this.lookupCell(gx + NEAR_OX[dir]!, gy + NEAR_OY[dir]!, stamp);
					if (c2 === -1) continue;
					if (cnt * cellCount[c2]! > MAX_EXACT_PAIR_PRODUCT) {
						if (hasCharge) this.applyFarCellPair(c, c2, chargeAlpha, distMaxSq);
						continue;
					}
					const head2 = cellHead[c2]!;
					for (let i = head; i !== -1; i = nodeNext[i]!) {
						const xi = px[i]!;
						const yi = py[i]!;
						const ri = rad[i]!;
						const pi = pinned[i]!;
						const gi = groupIdx[i]!;
						for (let j = head2; j !== -1; j = nodeNext[j]!) {
							let dx = px[j]! - xi;
							let dy = py[j]! - yi;
							let d2 = dx * dx + dy * dy;
							if (hasCharge && d2 < distMaxSq && (!multiSubject || gi === groupIdx[j]!)) {
								if (d2 < 1e-6) {
									const ang = deterministicAngle(i, j);
									dx = Math.cos(ang) * 1e-3;
									dy = Math.sin(ang) * 1e-3;
									d2 = 1e-6;
								}
								const f = chargeAlpha / (d2 < 1 ? 1 : d2);
								const fx = dx * f;
								const fy = dy * f;
								if (!pi) {
									vx[i] = vx[i]! - fx;
									vy[i] = vy[i]! - fy;
								}
								if (!pinned[j]) {
									vx[j] = vx[j]! + fx;
									vy[j] = vy[j]! + fy;
								}
							}
							const rj = rad[j]!;
							const minR = ri + rj;
							if (d2 < minR * minR) {
								if (d2 < 1e-6) {
									const ang = deterministicAngle(i, j);
									dx = Math.cos(ang) * 1e-3;
									dy = Math.sin(ang) * 1e-3;
									d2 = 1e-6;
								}
								const d = Math.sqrt(d2);
								const overlap = (minR - d) / d;
								const r2i = ri * ri;
								const r2j = rj * rj;
								const wi = r2j / (r2i + r2j);
								const wj = 1 - wi;
								const posScale = overlap * COLLIDE_POS_STRENGTH;
								const velScale = overlap * COLLIDE_VEL_STRENGTH;
								if (!pi) {
									px[i] = px[i]! - dx * posScale * wi;
									py[i] = py[i]! - dy * posScale * wi;
									vx[i] = vx[i]! - dx * velScale * wi;
									vy[i] = vy[i]! - dy * velScale * wi;
								}
								if (!pinned[j]) {
									px[j] = px[j]! + dx * posScale * wj;
									py[j] = py[j]! + dy * posScale * wj;
									vx[j] = vx[j]! + dx * velScale * wj;
									vy[j] = vy[j]! + dy * velScale * wj;
								}
							}
						}
					}
				}
			}

			// 1b. Fast cell-to-cell monopole repulsion beyond immediate 3x3 cells (out to chargeDistMax).
			if (hasCharge && activeCells > 1) {
				if (!multiSubject && activeCells <= 48) {
					// Small single-subject graph: direct cell-pair scan (zero hash probes, full range).
					for (let c1 = 0; c1 < activeCells; c1++) {
						const gx1 = cellGx[c1]!;
						const gy1 = cellGy[c1]!;
						for (let c2 = c1 + 1; c2 < activeCells; c2++) {
							const dgx = cellGx[c2]! - gx1;
							const dgy = cellGy[c2]! - gy1;
							if (dgx >= -1 && dgx <= 1 && dgy >= -1 && dgy <= 1) continue;
							this.applyFarCellPair(c1, c2, chargeAlpha, distMaxSq);
						}
					}
				} else {
					// Large or multi-subject graph: O(C) forward half-ring hash lookups (completely subject-independent).
					const ring = this.useFarRing4 ? FAR_RING_4 : FAR_RING_3;
					const rox = ring.ox;
					const roy = ring.oy;
					const ringLen = rox.length;
					for (let c1 = 0; c1 < activeCells; c1++) {
						const gx1 = cellGx[c1]!;
						const gy1 = cellGy[c1]!;
						for (let r = 0; r < ringLen; r++) {
							const ngx = gx1 + rox[r]!;
							const ngy = gy1 + roy[r]!;
							let h = (Math.imul(ngx, 73856093) ^ Math.imul(ngy, 19349663)) & mask;
							while (hashStamp[h] === stamp) {
								const c2 = hashSlot[h]!;
								if (cellGx[c2] === ngx && cellGy[c2] === ngy) {
									this.applyFarCellPair(c1, c2, chargeAlpha, distMaxSq);
									break;
								}
								h = (h + 1) & mask;
							}
						}
					}
				}

				// Scatter accumulated cell accelerations to member nodes in one O(N) pass.
				for (let c = 0; c < activeCells; c++) {
					const fx = cellFx[c]!;
					const fy = cellFy[c]!;
					if (fx === 0 && fy === 0) continue;
					for (let i = cellHead[c]!; i !== -1; i = nodeNext[i]!) {
						if (pinned[i]) continue;
						vx[i] = vx[i]! + fx;
						vy[i] = vy[i]! + fy;
					}
				}
			}
		}

		// 2. Link spring pass (flat Int32Array + Float64Array, degree-weighted bias).
		const linkCount = this.linkCount;
		if (linkCount > 0) {
			const linkSrc = this.linkSrc;
			const linkTgt = this.linkTgt;
			const linkDist = this.linkDist;
			const linkStr = this.linkStr;
			const linkBias = this.linkBias;
			for (let i = 0; i < linkCount; i++) {
				const s = linkSrc[i]!;
				const t = linkTgt[i]!;
				let dx = px[t]! + vx[t]! - px[s]! - vx[s]!;
				let dy = py[t]! + vy[t]! - py[s]! - vy[s]!;
				let l = Math.sqrt(dx * dx + dy * dy);
				if (l < 1e-6) {
					const ang = deterministicAngle(s, t);
					dx = Math.cos(ang) * 1e-3;
					dy = Math.sin(ang) * 1e-3;
					l = 1e-3;
				}
				const f = ((l - linkDist[i]!) / l) * alpha * linkStr[i]!;
				dx *= f;
				dy *= f;
				const b = linkBias[i]!;
				if (!pinned[t]) {
					vx[t] = vx[t]! - dx * b;
					vy[t] = vy[t]! - dy * b;
				}
				const b1 = 1 - b;
				if (!pinned[s]) {
					vx[s] = vx[s]! + dx * b1;
					vy[s] = vy[s]! + dy * b1;
				}
			}
		}

		// 3. Global origin gravity (single-subject full view only; disabled on multi-subject & partial subsets).
		if (!multiSubject && this.centerPull > 0) {
			const pull = this.centerPull * alpha;
			for (let i = 0; i < n; i++) {
				if (pinned[i]) continue;
				vx[i] = vx[i]! - px[i]! * pull;
				vy[i] = vy[i]! - py[i]! * pull;
			}
		}

		// 4. Per-subject gravity (multi-subject) + O(G^2 + N) subject/branch blob separation.
		const gCount = this.groupCount;
		const needSubjectGravity = multiSubject && this.centerStrength > 0 && gCount > 0;
		const needClusterSep = gCount >= 2 && this.groupRepel > 0;
		if (needSubjectGravity || needClusterSep) {
			const groupOffsets = this.groupOffsets;
			const groupMembers = this.groupMembers;
			const groupHasPinned = this.groupHasPinned;
			const groupCx = this.groupCx;
			const groupCy = this.groupCy;
			const groupRad = this.groupRad;
			const groupPushX = this.groupPushX;
			const groupPushY = this.groupPushY;
			const size = this.sizeMultiplier;

			// Compute each group's centroid (and bounding radius when cluster separation is active) once.
			for (let g = 0; g < gCount; g++) {
				const start = groupOffsets[g]!;
				const end = groupOffsets[g + 1]!;
				const len = end - start;
				let sumX = 0;
				let sumY = 0;
				for (let k = start; k < end; k++) {
					const idx = groupMembers[k]!;
					sumX += px[idx]!;
					sumY += py[idx]!;
				}
				const cx = sumX / len;
				const cy = sumY / len;
				groupCx[g] = cx;
				groupCy[g] = cy;
				groupPushX[g] = 0;
				groupPushY[g] = 0;
				if (needClusterSep) {
					let maxR = GROUP_MIN_RADIUS;
					for (let k = start; k < end; k++) {
						const idx = groupMembers[k]!;
						const d = Math.hypot(px[idx]! - cx, py[idx]! - cy) + (rad[idx]! - COLLIDE_PADDING) + GROUP_PADDING;
						if (d > maxR) maxR = d;
					}
					groupRad[g] = maxR;
				}
			}

			// 4a. Per-subject gravity (multi-subject): each subject pulls ONLY its own items toward its own centroid.
			if (needSubjectGravity) {
				const pull = this.centerStrength * CENTER_SCALE * alpha;
				for (let g = 0; g < gCount; g++) {
					const start = groupOffsets[g]!;
					const end = groupOffsets[g + 1]!;
					if (end - start <= 1 || groupHasPinned[g]) continue;
					const cx = groupCx[g]!;
					const cy = groupCy[g]!;
					for (let k = start; k < end; k++) {
						const idx = groupMembers[k]!;
						if (pinned[idx]) continue;
						vx[idx] = vx[idx]! + (cx - px[idx]!) * pull;
						vy[idx] = vy[idx]! + (cy - py[idx]!) * pull;
					}
				}
			} else if (!multiSubject && !this.isPartialSubset && needClusterSep) {
				// Single-subject multi-section mode: gentle intra-branch cohesion keeps each section tidy.
				const pull = GROUP_COHESION_SCALE * this.groupRepel * alpha;
				for (let g = 0; g < gCount; g++) {
					const start = groupOffsets[g]!;
					const end = groupOffsets[g + 1]!;
					if (end - start <= 1) continue;
					const cx = groupCx[g]!;
					const cy = groupCy[g]!;
					for (let k = start; k < end; k++) {
						const idx = groupMembers[k]!;
						if (pinned[idx]) continue;
						vx[idx] = vx[idx]! + (cx - px[idx]!) * pull;
						vy[idx] = vy[idx]! + (cy - py[idx]!) * pull;
					}
				}
			}

			// 4b. O(G^2) blob-to-blob separation accumulated per group, then scattered in one O(N) pass.
			if (needClusterSep) {
				const softFactor = multiSubject ? SUBJECT_SOFT_FACTOR : 2.0;
				const strength = this.groupRepel;
				for (let i = 0; i < gCount; i++) {
					const cxi = groupCx[i]!;
					const cyi = groupCy[i]!;
					const ri = groupRad[i]!;
					for (let j = i + 1; j < gCount; j++) {
						let dx = groupCx[j]! - cxi;
						let dy = groupCy[j]! - cyi;
						let dist = Math.hypot(dx, dy);
						if (dist < 1e-3) {
							const angle = (i * 1.61803398875 + j * 2.399963229728653) % (2 * Math.PI);
							dx = Math.cos(angle);
							dy = Math.sin(angle);
							dist = 1;
						}
						const minDist = groupDistance(ri, groupRad[j]!, size);
						const softLimit = minDist * softFactor;
						if (dist >= softLimit) continue;
						const ux = dx / dist;
						const uy = dy / dist;
						let push = 0;
						if (dist < minDist) {
							push += ((minDist - dist) / minDist) * GROUP_OVERLAP_PUSH * strength * alpha;
						}
						push += (1 - dist / softLimit) * GROUP_SOFT_PUSH * strength * alpha;
						if (push <= 0) continue;
						const fx = ux * push;
						const fy = uy * push;
						groupPushX[i] = groupPushX[i]! - fx;
						groupPushY[i] = groupPushY[i]! - fy;
						groupPushX[j] = groupPushX[j]! + fx;
						groupPushY[j] = groupPushY[j]! + fy;
					}
				}
				for (let g = 0; g < gCount; g++) {
					const fx = groupPushX[g]!;
					const fy = groupPushY[g]!;
					if (fx === 0 && fy === 0) continue;
					const start = groupOffsets[g]!;
					const end = groupOffsets[g + 1]!;
					for (let k = start; k < end; k++) {
						const idx = groupMembers[k]!;
						if (pinned[idx]) continue;
						vx[idx] = vx[idx]! + fx;
						vy[idx] = vy[idx]! + fy;
					}
				}
			}
		}

		// 5. Velocity damping + position integration + max kinetic movement tracking for auto-sleep.
		const decay = 1 - this._velocityDecay;
		let maxMoveSq = 0;
		for (let i = 0; i < n; i++) {
			if (pinned[i]) {
				vx[i] = 0;
				vy[i] = 0;
				continue;
			}
			const nvx = vx[i]! * decay;
			const nvy = vy[i]! * decay;
			vx[i] = nvx;
			vy[i] = nvy;
			px[i] = px[i]! + nvx;
			py[i] = py[i]! + nvy;
			const moveSq = nvx * nvx + nvy * nvy;
			if (moveSq > maxMoveSq) maxMoveSq = moveSq;
		}
		return maxMoveSq;
	}
}

/** A stopped simulation over `nodes` and the edges between them; drive it with tick() or restart(). */
export function createSimulation(
	nodes: SimNode[],
	edges: readonly GraphEdge[],
	config: GraphConfig,
	isPartialSubset = false,
	nodeGroup?: ReadonlyMap<string, string>,
	options?: ForceOptions,
): { simulation: GraphSimulation; links: SimLink[] } {
	const ids = new Set(nodes.map((n) => n.id));
	const links: SimLink[] = edges
		.filter((e) => ids.has(e.from) && ids.has(e.to))
		.map((e) => ({ id: e.id, from: e.from, to: e.to, source: e.from, target: e.to }));
	const simulation = new FastSimulation(nodes)
		.alphaMin(SIM_ALPHA_MIN)
		.alphaDecay(SIM_ALPHA_DECAY)
		.stop();
	configureForces(simulation, links, config, isPartialSubset, nodeGroup, options);
	return { simulation, links };
}

/** Gives a node back to the layout, unless the user put it where it is. */
function unpin(node: SimNode): void {
	node.fx = node.held ? node.x : null;
	node.fy = node.held ? node.y : null;
}

/** Keeps the node where it is, whatever the layout does. */
export function hold(node: SimNode): void {
	node.held = true;
	node.fx = node.x;
	node.fy = node.y;
}

/** Gives all held nodes back to the layout. */
export function releaseHeld(nodes: readonly SimNode[]): void {
	for (const node of nodes) {
		if (!node.held) continue;
		node.held = false;
		if (!node.frozenPin && !node.pinnedAnchor) unpin(node);
	}
}

/** The node `id` and everything below it. */
export function branchOf(nodes: readonly SimNode[], id: string): SimNode[] {
	const children = new Map<string, SimNode[]>();
	const branch: SimNode[] = [];
	for (const node of nodes) {
		if (node.id === id) branch.push(node);
		else if (node.node.parent !== null) {
			const siblings = children.get(node.node.parent);
			if (siblings) siblings.push(node);
			else children.set(node.node.parent, [node]);
		}
	}
	for (const node of branch) branch.push(...(children.get(node.id) ?? []));
	return branch;
}

/** Moves the nodes as one piece, with their pins. */
export function moveBranch(branch: readonly SimNode[], dx: number, dy: number): void {
	for (const node of branch) {
		node.x += dx;
		node.y += dy;
		if (node.fx != null) node.fx = node.x;
		if (node.fy != null) node.fy = node.y;
	}
}

/**
 * Selects only nodes inside `rect` (plus pinned 1-hop boundary anchors so edges stay taut)
 * for force calculation. Off-screen non-boundary nodes are excluded from physics and stay frozen.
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
					unpin(node);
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
					unpin(node);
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
	options?: ForceOptions,
): void {
	simulation.nodes(activeNodes);
	configureForces(simulation, activeLinks, config, isPartialSubset, nodeGroup, options);
}

/**
 * (Re)apply the Forces and node size of `config`; call restart() afterwards to animate.
 * - On single-subject graphs, global origin-pull is disabled on partial viewport subsets so zoomed
 *   clusters never drift toward `(0, 0)` against pinned boundary anchors.
 * - On overall multi-subject graphs, global origin-pull and global charge are replaced by per-subject
 *   gravity and per-subject repulsion so each subject's gravity affects ONLY its own items.
 */
export function configureForces(
	simulation: GraphSimulation,
	links: SimLink[],
	config: GraphConfig,
	isPartialSubset = false,
	nodeGroup?: ReadonlyMap<string, string>,
	options?: ForceOptions,
): void {
	if (simulation instanceof FastSimulation) {
		simulation.configure(links, config, isPartialSubset, nodeGroup, options);
	}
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
					unpin(node);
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
			unpin(node);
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
		const { id, weight } = queue[head]!;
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

// Below 0.45 a label is less than 7 px high.
const LABEL_FADE_START = 0.45;
const LABEL_FADE_END = 0.7;

/**
 * Label opacity at a zoom level: labels fade out as you zoom out, like Obsidian.
 * A higher text fade threshold hides them sooner; each step of 1 doubles the zoom needed.
 */
export function labelOpacity(scale: number, textFadeMultiplier: number): number {
	const visible = scale * 2 ** -textFadeMultiplier;
	return Math.min(1, Math.max(0, (visible - LABEL_FADE_START) / (LABEL_FADE_END - LABEL_FADE_START)));
}
