// Hierarchical parent clustering (Level of Detail) for the study graph. Must not import "obsidian".
// Replaces groups of descendant nodes with their parent drawn proportionally bigger so large
// single-subject and multi-subject graphs stay fast and legible within an adjustable on-screen node budget.

import { isNodeInRect } from "./graph-layout";
import type { GraphEdge, GraphNode, WorldRect } from "./graph-layout";

export const CLUSTER_AREA_FACTOR = 0.45;
export const CLUSTER_SOFT_CAP_RADIUS = 72;
export const CLUSTER_LOG_GROWTH = 12;
export const DEFAULT_MIN_GROUP_SIZE = 2;
export const DEFAULT_BUDGET_HYSTERESIS = 0.15;
export const SMALL_GRAPH_NODE_THRESHOLD = 30;
const HYSTERESIS_DIST_FACTOR_SQ = 0.78 * 0.78;
/** N children of one parent settle in a disc of about this radius times sqrt(N) (measured with the default forces). */
const HIDDEN_CHILD_SPREAD = 42;

export interface CollapsePoint {
	x: number;
	y: number;
}

export interface CollapseOptions {
	/**
	 * Maximum effective tree depth whose children stay expanded:
	 * - `0`: collapse all groups into top-level roots (`course` nodes)
	 * - `1`: keep roots + depth-1 hubs (`section`s / top branches), collapse deeper groups
	 * - `2`: keep up to depth-2 nodes (`item`s / page sections), collapse depth-3+ groups
	 * - `Infinity`: no fixed depth cap (default when `maxVisibleNodes` is used)
	 */
	maxDepth?: number;
	/**
	 * Target maximum number of nodes kept on screen (inside `viewportRect`, or total when `viewportRect`
	 * is omitted). When finite, groups are expanded shallowest-first and closest-to-viewport-center until
	 * expanding the next group would exceed this budget; remaining groups stay collapsed into larger parents.
	 */
	maxVisibleNodes?: number;
	/** Visible world rectangle (with margin) used for viewport-aware budget collapsing. */
	viewportRect?: WorldRect | null;
	/** Live node positions (used to estimate parent/child visibility against `viewportRect`). */
	positions?: ReadonlyMap<string, CollapsePoint>;
	/** Parent IDs that were expanded on the previous LOD pass (for smooth pan/zoom hysteresis). */
	previouslyExpandedIds?: ReadonlySet<string>;
	/** Extra budget ratio (default 0.15) granted to previously expanded parents to prevent boundary flicker. */
	hysteresisRatio?: number;
	/** Node radius multiplier (from GraphConfig) for accurate viewport intersection checks. */
	nodeSizeMultiplier?: number;
	/** Minimum number of descendants a parent must have to be replaced as a group (default 2). */
	minGroupSize?: number;
	/** Node IDs that must stay expanded regardless of depth or budget (e.g. clicked clusters or ancestors of active nodes). */
	expandedIds?: ReadonlySet<string>;
	/** Node IDs explicitly collapsed by the user regardless of depth or budget. */
	collapsedIds?: ReadonlySet<string>;
}

export interface CollapsedGraph {
	/** Active nodes after replacing collapsed descendant groups with proportionally larger parents. */
	nodes: GraphNode[];
	/** Edges remapped to active representatives, with internal self-edges dropped and duplicates merged. */
	edges: GraphEdge[];
	/** Maps every input node id -> its visible representative node id (itself when visible, else its collapsed ancestor). */
	representativeOf: Map<string, string>;
	/** Maps each collapsed parent id -> all hidden descendant node ids absorbed into it. */
	absorbedBy: Map<string, string[]>;
	/** Total tree descendant count for every input node (used by context menus for Collapse/Expand). */
	descendantCounts: Map<string, number>;
	/** Parent node IDs whose direct children are expanded in this result (feed back as `previouslyExpandedIds`). */
	expandedParentIds: Set<string>;
	/** Number of active nodes currently intersecting `viewportRect` (or total active nodes when no `viewportRect`). */
	onScreenCount: number;
}

interface LodTier {
	depth: number;
	enter: number;
	exit: number;
}

const SINGLE_SUBJECT_TIERS: readonly LodTier[] = [
	{ depth: 0, enter: 0.18, exit: 0.22 },
	{ depth: 1, enter: 0.48, exit: 0.54 },
	{ depth: 2, enter: 0.75, exit: 0.82 },
];

const MULTI_SUBJECT_TIERS: readonly LodTier[] = [
	{ depth: 0, enter: 0.28, exit: 0.34 },
	{ depth: 1, enter: 0.58, exit: 0.65 },
	{ depth: 2, enter: 0.85, exit: 0.92 },
];

const SMALL_GRAPH_TIERS: readonly LodTier[] = [{ depth: 1, enter: 0.2, exit: 0.24 }];

/**
 * Computes a proportionally larger radius for a parent node absorbing `absorbedRadii`.
 * Uses area-based scaling with a smooth logarithmic taper above `CLUSTER_SOFT_CAP_RADIUS`
 * so larger groups always look visibly larger without dominating the whole viewport.
 */
export function collapsedParentRadius(baseR: number, absorbedRadii: readonly number[]): number {
	if (absorbedRadii.length === 0) return baseR;
	let area = baseR * baseR;
	for (const r of absorbedRadii) {
		area += CLUSTER_AREA_FACTOR * r * r;
	}
	const raw = Math.sqrt(area);
	const radius =
		raw <= CLUSTER_SOFT_CAP_RADIUS
			? raw
			: CLUSTER_SOFT_CAP_RADIUS + Math.log1p(raw - CLUSTER_SOFT_CAP_RADIUS) * CLUSTER_LOG_GROWTH;
	return Math.round(radius * 100) / 100;
}

/**
 * Picks the active LOD `maxDepth` for a viewport `scale`, with hysteresis relative to `currentMaxDepth`
 * so zooming near a boundary never flickers between collapsed and expanded states.
 */
export function chooseLodMaxDepth(
	scale: number,
	totalNodes: number,
	isMultiSubject: boolean,
	currentMaxDepth: number = Infinity,
): number {
	const tiers = isMultiSubject
		? MULTI_SUBJECT_TIERS
		: totalNodes <= SMALL_GRAPH_NODE_THRESHOLD
			? SMALL_GRAPH_TIERS
			: SINGLE_SUBJECT_TIERS;

	if (tiers.length === 0) return Infinity;

	const currentIdx = tiers.findIndex((t) => t.depth === currentMaxDepth);
	if (currentIdx === -1) {
		// Currently fully expanded (or unknown): drop to the coarsest tier whose enter threshold exceeds scale.
		for (const tier of tiers) {
			if (scale < tier.enter) return tier.depth;
		}
		return Infinity;
	}

	// Check if zoomed even further out into a coarser tier.
	for (let i = 0; i < currentIdx; i++) {
		if (scale < tiers[i]!.enter) return tiers[i]!.depth;
	}

	// Check if zoomed far enough in to step up to a finer tier (or full detail).
	let idx = currentIdx;
	while (idx < tiers.length && scale > tiers[idx]!.exit) {
		idx++;
	}
	return idx < tiers.length ? tiers[idx]!.depth : Infinity;
}

/** Cycle-safe list of ancestor IDs from `nodeId`'s parent up to its root. */
export function ancestorIds(nodeId: string, byId: ReadonlyMap<string, GraphNode>): string[] {
	const out: string[] = [];
	const seen = new Set<string>([nodeId]);
	let cur = byId.get(nodeId)?.parent ?? null;
	while (cur && !seen.has(cur) && byId.has(cur)) {
		seen.add(cur);
		out.push(cur);
		cur = byId.get(cur)?.parent ?? null;
	}
	return out;
}

interface ExpansionPreview {
	autoExpanded: string[];
	newCandidates: string[];
	deltaOnScreen: number;
}

/**
 * Replaces groups of descendant nodes with their parent node (drawn proportionally larger).
 * Supports both fixed-depth collapsing (`maxDepth`) and budget-driven viewport-aware collapsing
 * (`maxVisibleNodes` + `viewportRect`), keeping on-screen node count bounded to reduce lag.
 * Pure & deterministic: never mutates the input `nodes` or `edges`.
 */
export function collapseGraph(
	nodes: readonly GraphNode[],
	edges: readonly GraphEdge[],
	options: CollapseOptions,
): CollapsedGraph {
	const minGroupSize = options.minGroupSize ?? DEFAULT_MIN_GROUP_SIZE;
	const maxDepth = options.maxDepth ?? Infinity;
	const maxVisibleNodes = options.maxVisibleNodes;
	const useBudget = maxVisibleNodes !== undefined && Number.isFinite(maxVisibleNodes);
	const expandedIds = options.expandedIds;
	const collapsedIds = options.collapsedIds;
	const viewportRect = options.viewportRect ?? null;
	const positions = options.positions;
	const previouslyExpandedIds = options.previouslyExpandedIds;
	const hysteresisRatio = Math.max(0, options.hysteresisRatio ?? DEFAULT_BUDGET_HYSTERESIS);
	const sizeMultiplier = options.nodeSizeMultiplier ?? 1;

	const byId = new Map<string, GraphNode>();
	for (const node of nodes) byId.set(node.id, node);

	const hasExplicitCollapses = collapsedIds !== undefined && collapsedIds.size > 0;

	const childrenOf = new Map<string, string[]>();
	const roots: string[] = [];
	for (const node of nodes) {
		const p = node.parent;
		if (p !== null && p !== node.id && byId.has(p)) {
			const list = childrenOf.get(p);
			if (list) list.push(node.id);
			else childrenOf.set(p, [node.id]);
		} else {
			roots.push(node.id);
		}
	}

	// Break any degenerate parent cycles by ensuring every node is reachable from `roots`.
	const reachable = new Set<string>();
	const markReachable = (rootId: string) => {
		const stack = [rootId];
		while (stack.length > 0) {
			const id = stack.pop()!;
			if (reachable.has(id)) continue;
			reachable.add(id);
			for (const cid of childrenOf.get(id) ?? []) {
				if (!reachable.has(cid)) stack.push(cid);
			}
		}
	};
	for (const r of roots) markReachable(r);
	for (const node of nodes) {
		if (!reachable.has(node.id)) {
			roots.push(node.id);
			markReachable(node.id);
		}
	}

	// Compute effective depth per node. In crawl hierarchies, `course` often wraps a single root
	// web page item which itself branches into sections/pages — treat that 1-child bridge as depth 0
	// so its branches sit at effective depth 1 just like Moodle sections.
	const effectiveDepth = new Map<string, number>();
	const estPos = new Map<string, CollapsePoint>();
	const bfsOrder: string[] = [];
	let maxObservedDepth = 0;

	for (const rootId of roots) {
		if (effectiveDepth.has(rootId)) continue;
		const rootNode = byId.get(rootId)!;
		effectiveDepth.set(rootId, 0);
		estPos.set(rootId, positions?.get(rootId) ?? { x: rootNode.x, y: rootNode.y });
		const live = positions?.has(rootId) ?? false;
		const queue: string[] = [rootId];
		for (let head = 0; head < queue.length; head++) {
			const id = queue[head]!;
			bfsOrder.push(id);
			const depth = effectiveDepth.get(id) ?? 0;
			if (depth > maxObservedDepth) maxObservedDepth = depth;
			const kids = childrenOf.get(id) ?? [];
			const node = byId.get(id)!;
			const pPos = estPos.get(id)!;
			const isSingleRootBridge =
				depth === 0 &&
				node.kind === "course" &&
				kids.length === 1 &&
				byId.get(kids[0]!)?.kind === "item" &&
				(childrenOf.get(kids[0]!)?.length ?? 0) >= 2;
			const nextDepth = isSingleRootBridge ? 0 : depth + 1;
			// A hidden child grows out of its parent on the live graph, so it lands near it however far off its layout
			// spot is. Taking that spot would call the children of a big group off screen, and expand them all at once.
			const reach = live ? HIDDEN_CHILD_SPREAD * Math.sqrt(kids.length) : Infinity;
			kids.forEach((cid, k) => {
				if (effectiveDepth.has(cid)) return;
				effectiveDepth.set(cid, nextDepth);
				const cNode = byId.get(cid)!;
				const dx = cNode.x - node.x;
				const dy = cNode.y - node.y;
				const far = Math.hypot(dx, dy);
				const shrink = far > reach ? (reach * Math.sqrt((k + 1) / kids.length)) / far : 1;
				estPos.set(cid, positions?.get(cid) ?? { x: pPos.x + dx * shrink, y: pPos.y + dy * shrink });
				queue.push(cid);
			});
		}
	}

	// Post-order computation of all descendants for every node.
	const descendantsOf = new Map<string, string[]>();
	const descendantCounts = new Map<string, number>();
	const visitedPost = new Set<string>();
	const collectDescendants = (id: string): string[] => {
		const cached = descendantsOf.get(id);
		if (cached) return cached;
		if (visitedPost.has(id)) return [];
		visitedPost.add(id);
		const out: string[] = [];
		for (const cid of childrenOf.get(id) ?? []) {
			if (visitedPost.has(cid)) continue;
			out.push(cid);
			for (const grand of collectDescendants(cid)) out.push(grand);
		}
		descendantsOf.set(id, out);
		descendantCounts.set(id, out.length);
		return out;
	};
	for (const r of roots) collectDescendants(r);

	// Node and subtree viewport intersection checks (O(N) bottom-up using reverse BFS order).
	const nodeOnScreen = new Map<string, boolean>();
	const subtreeOnScreen = new Map<string, boolean>();
	let allOnScreenCount = 0;
	for (const id of bfsOrder) {
		const node = byId.get(id)!;
		const pos = estPos.get(id)!;
		const visible = viewportRect === null ? true : isNodeInRect(pos, node.r, node.kind, viewportRect, sizeMultiplier);
		nodeOnScreen.set(id, visible);
		if (visible) allOnScreenCount++;
	}
	for (let i = bfsOrder.length - 1; i >= 0; i--) {
		const id = bfsOrder[i]!;
		let anyVisible = nodeOnScreen.get(id) ?? false;
		if (!anyVisible) {
			for (const cid of childrenOf.get(id) ?? []) {
				if (subtreeOnScreen.get(cid)) {
					anyVisible = true;
					break;
				}
			}
		}
		subtreeOnScreen.set(id, anyVisible);
	}

	// Fast path: nothing can be collapsed when neither depth cap nor budget cap nor explicit collapses apply.
	if (!Number.isFinite(maxDepth) && !useBudget && !hasExplicitCollapses) {
		const representativeOf = new Map<string, string>();
		const expandedParentIds = new Set<string>();
		const outNodes: GraphNode[] = [];
		for (const node of nodes) {
			representativeOf.set(node.id, node.id);
			if ((childrenOf.get(node.id)?.length ?? 0) > 0) expandedParentIds.add(node.id);
			outNodes.push(node.collapsedCount ? { ...node, collapsedCount: undefined } : node);
		}
		return {
			nodes: outNodes,
			edges: edges.filter((e) => byId.has(e.from) && byId.has(e.to)),
			representativeOf,
			absorbedBy: new Map(),
			descendantCounts,
			expandedParentIds,
			onScreenCount: allOnScreenCount,
		};
	}

	const canCollapse = (id: string): boolean => (descendantCounts.get(id) ?? 0) >= minGroupSize;
	const isForcedExpanded = (id: string): boolean => expandedIds?.has(id) ?? false;
	const isForcedCollapsed = (id: string): boolean => !isForcedExpanded(id) && (collapsedIds?.has(id) ?? false);

	// Decide which parent nodes are expanded.
	const expandedSet = new Set<string>();

	if (useBudget) {
		const budget = Math.max(1, Math.floor(maxVisibleNodes!));
		const stayBudget = hysteresisRatio > 0 ? Math.max(budget, Math.ceil(budget * (1 + hysteresisRatio))) : budget;

		let centerX = 0;
		let centerY = 0;
		if (viewportRect !== null) {
			centerX = (viewportRect.minX + viewportRect.maxX) / 2;
			centerY = (viewportRect.minY + viewportRect.maxY) / 2;
		} else if (bfsOrder.length > 0) {
			for (const id of bfsOrder) {
				const p = estPos.get(id)!;
				centerX += p.x;
				centerY += p.y;
			}
			centerX /= bfsOrder.length;
			centerY /= bfsOrder.length;
		}

		// Preview the newly revealed active nodes when a set of roots/children enters the frontier,
		// following any non-collapsible parents or explicitly forced-expanded nodes.
		const previewReveal = (seedIds: readonly string[]): ExpansionPreview => {
			const autoExpanded: string[] = [];
			const newCandidates: string[] = [];
			let deltaOnScreen = 0;
			const seen = new Set<string>();
			const queue: string[] = [...seedIds];

			for (let head = 0; head < queue.length; head++) {
				const id = queue[head]!;
				if (seen.has(id)) continue;
				seen.add(id);
				if (nodeOnScreen.get(id)) deltaOnScreen++;

				const kids = childrenOf.get(id);
				if (!kids || kids.length === 0) continue;

				const forcedOpen = isForcedExpanded(id);
				if (!canCollapse(id) || forcedOpen) {
					autoExpanded.push(id);
					for (const cid of kids) {
						if (!seen.has(cid)) queue.push(cid);
					}
					continue;
				}

				if (!isForcedCollapsed(id) && (effectiveDepth.get(id) ?? 0) < maxDepth && subtreeOnScreen.get(id)) {
					newCandidates.push(id);
				}
			}
			return { autoExpanded, newCandidates, deltaOnScreen };
		};

		const bucketsByDepth = new Map<number, string[]>();
		const enqueueCandidate = (id: string) => {
			const d = effectiveDepth.get(id) ?? 0;
			const list = bucketsByDepth.get(d);
			if (list) list.push(id);
			else bucketsByDepth.set(d, [id]);
		};

		const initial = previewReveal(roots);
		let onScreenCount = initial.deltaOnScreen;
		for (const id of initial.autoExpanded) expandedSet.add(id);
		for (const id of initial.newCandidates) enqueueCandidate(id);

		// Shallowest-first, closest-to-viewport-center greedy expansion within the adjustable node budget.
		for (let depth = 0; depth <= maxObservedDepth; depth++) {
			let pending = bucketsByDepth.get(depth);
			while (pending && pending.length > 0) {
				bucketsByDepth.set(depth, []);
				const scored = pending.map((id) => {
					const pos = estPos.get(id)!;
					const dx = pos.x - centerX;
					const dy = pos.y - centerY;
					const rawDistSq = dx * dx + dy * dy;
					const wasExpanded = previouslyExpandedIds?.has(id) ?? false;
					const priorityDistSq = wasExpanded ? rawDistSq * HYSTERESIS_DIST_FACTOR_SQ : rawDistSq;
					const preview = previewReveal(childrenOf.get(id) ?? []);
					return { id, wasExpanded, priorityDistSq, preview };
				});

				scored.sort((a, b) => {
					if (a.priorityDistSq !== b.priorityDistSq) return a.priorityDistSq - b.priorityDistSq;
					if (a.preview.deltaOnScreen !== b.preview.deltaOnScreen) {
						return a.preview.deltaOnScreen - b.preview.deltaOnScreen;
					}
					return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
				});

				for (const item of scored) {
					const limit = item.wasExpanded ? stayBudget : budget;
					if (onScreenCount + item.preview.deltaOnScreen > limit) continue;
					expandedSet.add(item.id);
					for (const autoId of item.preview.autoExpanded) expandedSet.add(autoId);
					onScreenCount += item.preview.deltaOnScreen;
					for (const candId of item.preview.newCandidates) enqueueCandidate(candId);
				}

				pending = bucketsByDepth.get(depth);
			}
		}
	} else {
		// Classic depth-based expansion (used when `maxVisibleNodes` is omitted).
		const decideDepth = (id: string, seen: Set<string>) => {
			if (seen.has(id)) return;
			seen.add(id);
			const kids = childrenOf.get(id);
			if (!kids || kids.length === 0) return;
			const depth = effectiveDepth.get(id) ?? 0;
			const shouldCollapse = canCollapse(id) && !isForcedExpanded(id) && (isForcedCollapsed(id) || depth >= maxDepth);
			if (shouldCollapse) return;
			expandedSet.add(id);
			for (const cid of kids) decideDepth(cid, seen);
		};
		const seen = new Set<string>();
		for (const r of roots) decideDepth(r, seen);
	}

	const outNodes: GraphNode[] = [];
	const representativeOf = new Map<string, string>();
	const absorbedBy = new Map<string, string[]>();
	const emitted = new Set<string>();
	let finalOnScreenCount = 0;

	const emit = (id: string): void => {
		if (emitted.has(id)) return;
		emitted.add(id);
		const node = byId.get(id);
		if (!node) return;

		const desc = descendantsOf.get(id) ?? [];
		const isCollapsed = desc.length > 0 && !expandedSet.has(id) && canCollapse(id);

		if (isCollapsed) {
			const absorbedRadii: number[] = new Array(desc.length);
			for (let i = 0; i < desc.length; i++) {
				const dId = desc[i]!;
				absorbedRadii[i] = byId.get(dId)!.r;
				representativeOf.set(dId, id);
				emitted.add(dId);
			}
			representativeOf.set(id, id);
			absorbedBy.set(id, desc);
			const collapsedNode: GraphNode = {
				...node,
				r: collapsedParentRadius(node.r, absorbedRadii),
				collapsedCount: desc.length,
			};
			outNodes.push(collapsedNode);
			if (nodeOnScreen.get(id)) finalOnScreenCount++;
			return;
		}

		representativeOf.set(id, id);
		outNodes.push(node.collapsedCount ? { ...node, collapsedCount: undefined } : node);
		if (nodeOnScreen.get(id)) finalOnScreenCount++;
		for (const cid of childrenOf.get(id) ?? []) {
			emit(cid);
		}
	};

	for (const r of roots) emit(r);

	// Remap edges to visible representatives, drop internal self-loops, and deduplicate parallel edges.
	const outEdges: GraphEdge[] = [];
	const seenEdgeKeys = new Set<string>();
	for (const edge of edges) {
		const from = representativeOf.get(edge.from);
		const to = representativeOf.get(edge.to);
		if (!from || !to || from === to) continue;
		const key = `${from}>${to}`;
		if (seenEdgeKeys.has(key)) continue;
		seenEdgeKeys.add(key);
		if (from === edge.from && to === edge.to) {
			outEdges.push(edge);
		} else {
			outEdges.push({ id: `collapsed:${key}`, from, to });
		}
	}

	return {
		nodes: outNodes,
		edges: outEdges,
		representativeOf,
		absorbedBy,
		descendantCounts,
		expandedParentIds: expandedSet,
		onScreenCount: finalOnScreenCount,
	};
}
