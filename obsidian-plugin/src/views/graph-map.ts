// Where subjects go on the study map. Must not import "obsidian": it is unit-tested directly in Node.

import {
	GROUP_MIN_RADIUS,
	GROUP_PADDING,
	WARMUP_TICKS,
	createSimulation,
	seedNodes,
	subjectDistance,
	type GraphConfig,
	type Point,
	type SimNode,
} from "./graph-forces";
import { detectGraphGroups } from "./graph-groups";
import type { GraphEdge, GraphLayout, GraphNode } from "./graph-layout";

/** Above this many nodes half the ticks are enough: the shape is only a start, the live simulation finishes it. */
const LARGE_SUBJECT_NODES = 180;
const SPOT_ANGLES = 24;

export interface Circle extends Point {
	r: number;
}

/** The circle of a subject, as the force that keeps subjects apart sees it. */
export function subjectCircle(nodes: readonly SimNode[], sizeMultiplier: number): Circle {
	const x = nodes.reduce((sum, n) => sum + n.x, 0) / nodes.length;
	const y = nodes.reduce((sum, n) => sum + n.y, 0) / nodes.length;
	const reach = nodes.map((n) => Math.hypot(n.x - x, n.y - y) + n.node.r * sizeMultiplier + GROUP_PADDING);
	return { x, y, r: Math.max(GROUP_MIN_RADIUS, ...reach) };
}

/** The centre nearest to `near` for a circle of radius `r` that keeps the distance to every circle in `taken`. */
export function freeSpot(r: number, taken: readonly Circle[], near: Point, distance: (r1: number, r2: number) => number): Point {
	if (taken.length === 0) return near;
	// Right of everything is always free; it is used only when no spot next to a circle is.
	let best: Point = { x: Math.max(...taken.map((c) => c.x + distance(r, c.r))), y: near.y };
	let bestGap = Infinity;
	for (const circle of taken) {
		const gap = distance(r, circle.r);
		for (let i = 0; i < SPOT_ANGLES; i++) {
			const angle = (2 * Math.PI * i) / SPOT_ANGLES;
			const spot = { x: circle.x + gap * Math.cos(angle), y: circle.y + gap * Math.sin(angle) };
			const from = Math.hypot(spot.x - near.x, spot.y - near.y);
			if (from > bestGap - 1e-6) continue;
			if (taken.some((c) => Math.hypot(spot.x - c.x, spot.y - c.y) < distance(r, c.r) - 1e-6)) continue;
			best = spot;
			bestGap = from;
		}
	}
	return best;
}

/**
 * Positions for the `shown` nodes of every subject that has none in `positions` yet. Each one takes its shape on its
 * own and then a free spot, as near to `near` as it gets (default: the middle of the others), so the subjects that are
 * already on the map stay where they are.
 */
export function placeSubjects(
	layout: GraphLayout,
	shown: readonly GraphNode[],
	edges: readonly GraphEdge[],
	positions: ReadonlyMap<string, Point>,
	config: GraphConfig,
	near?: Point,
): Map<string, Point> {
	const placed = new Map<string, Point>();
	const subjects = new Map<string, GraphNode[]>();
	for (const node of shown) {
		const key = node.subjectGroup ?? "";
		const list = subjects.get(key);
		if (list) list.push(node);
		else subjects.set(key, [node]);
	}
	const size = config.nodeSizeMultiplier;
	const taken: Circle[] = [];
	const fresh: [string, GraphNode[]][] = [];
	for (const [key, members] of subjects) {
		const known = members.flatMap((node) => {
			const at = positions.get(node.id);
			return at ? [{ id: node.id, node, x: at.x, y: at.y }] : [];
		});
		if (known.length > 0) taken.push(subjectCircle(known, size));
		else fresh.push([key, members]);
	}
	for (const [key, members] of fresh) {
		const nodes = seedNodes(layout, members, new Map());
		const groups = detectGraphGroups(members, edges);
		const { simulation } = createSimulation(nodes, edges, config, false, groups.nodeGroup, {
			multiSubject: key !== "" || groups.isMultiSubject,
		});
		simulation.tick(nodes.length > LARGE_SUBJECT_NODES ? WARMUP_TICKS / 2 : WARMUP_TICKS);
		const circle = subjectCircle(nodes, size);
		const middle = near ?? {
			x: taken.reduce((sum, c) => sum + c.x, 0) / Math.max(1, taken.length),
			y: taken.reduce((sum, c) => sum + c.y, 0) / Math.max(1, taken.length),
		};
		// A graph of one subject has nothing to keep away from, and its hub belongs at 0,0.
		const spot = key === "" ? circle : freeSpot(circle.r, taken, middle, (a, b) => subjectDistance(a, b, size));
		taken.push({ ...spot, r: circle.r });
		for (const node of nodes) placed.set(node.id, { x: node.x + spot.x - circle.x, y: node.y + spot.y - circle.y });
	}
	return placed;
}
