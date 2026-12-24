// Pure subject/branch grouping and background gradient-zone geometry for the study graph.
// Must not import "obsidian": unit-tested directly in Node.

import { clampScale, type GraphEdge, type GraphNode, type Viewport, type WorldRect } from "./graph-layout";

export const GROUP_PALETTE_SIZE = 8;
const ZONE_BASE_PADDING = 42;
const ZONE_LABEL_GAP = 10;
const COURSE_URL_RE = /\/course\/view\.php\b|\/study\/course\//i;
const COURSE_CODE_RE = /\(([A-Z][A-Z0-9]{1,5})(?:\s+[^)]*)?\)/;

export interface GraphGroup {
	id: string;
	label: string;
	/** Palette slot 0..7 mapped to Obsidian CSS variables (`--color-blue`, `--color-purple`, etc.). */
	colorIndex: number;
	nodeIds: string[];
}

export interface GroupAssignment {
	groups: GraphGroup[];
	/** Maps each grouped node id -> its `GraphGroup.id`. */
	nodeGroup: Map<string, string>;
	/** True when groups represent distinct subjects/courses rather than sections of a single subject. */
	isMultiSubject: boolean;
}

export interface PositionedPoint {
	x: number;
	y: number;
}

export interface GroupZoneGeometry {
	group: GraphGroup;
	cx: number;
	cy: number;
	radius: number;
	labelX: number;
	labelY: number;
	/** Smooth closed SVG path (`d`) hugging the group's nodes. */
	path: string;
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

function conciseGroupLabel(raw: string, max = 30): string {
	const trimmed = raw.replace(/\s+/g, " ").trim();
	const codeMatch = COURSE_CODE_RE.exec(trimmed);
	if (codeMatch?.[1]) {
		const code = codeMatch[1];
		const base = trimmed.replace(COURSE_CODE_RE, "").replace(/\s+/g, " ").trim();
		const combined = base && base !== code ? `${code} · ${base}` : code;
		const chars = Array.from(combined);
		return chars.length <= max ? combined : `${chars.slice(0, max - 1).join("")}…`;
	}
	const chars = Array.from(trimmed);
	return chars.length <= max ? trimmed : `${chars.slice(0, max - 1).join("")}…`;
}

function buildChildrenMap(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): Map<string, string[]> {
	const nodeIds = new Set(nodes.map((n) => n.id));
	const children = new Map<string, string[]>();
	const add = (parent: string, child: string) => {
		if (!nodeIds.has(parent) || !nodeIds.has(child) || parent === child) return;
		const list = children.get(parent) ?? [];
		if (!list.includes(child)) {
			list.push(child);
			children.set(parent, list);
		}
	};
	for (const node of nodes) {
		if (node.parent) add(node.parent, node.id);
	}
	for (const edge of edges) {
		add(edge.from, edge.to);
	}
	return children;
}

function collectSubtree(rootId: string, children: ReadonlyMap<string, readonly string[]>, blocked: ReadonlySet<string>): string[] {
	const out: string[] = [];
	const seen = new Set<string>([rootId]);
	const queue = [rootId];
	for (let i = 0; i < queue.length; i++) {
		const cur = queue[i]!;
		out.push(cur);
		for (const next of children.get(cur) ?? []) {
			if (seen.has(next) || blocked.has(next)) continue;
			seen.add(next);
			queue.push(next);
		}
	}
	return out;
}

function isCourseLikeNode(node: GraphNode): boolean {
	if (node.kind === "course" || node.kind === "attachment") return false;
	if (node.url && COURSE_URL_RE.test(node.url)) return true;
	return COURSE_CODE_RE.test(node.title);
}

/**
 * Partitions graph nodes into logical subject/branch groups so each group can receive:
 * - a soft tinted background gradient zone with its name, and
 * - strong inter-group repulsion so distinct subjects form clean separated blobs.
 */
export function detectGraphGroups(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): GroupAssignment {
	const groups: GraphGroup[] = [];
	const nodeGroup = new Map<string, string>();
	if (nodes.length === 0) return { groups, nodeGroup, isMultiSubject: false };

	// 1. Explicit subject groups (multi-subject / semester view).
	const explicitOrder: string[] = [];
	const explicitLabel = new Map<string, string>();
	const explicitColor = new Map<string, number>();
	const explicitMembers = new Map<string, string[]>();
	for (const node of nodes) {
		if (!node.subjectGroup) continue;
		if (!explicitMembers.has(node.subjectGroup)) {
			explicitOrder.push(node.subjectGroup);
			explicitLabel.set(node.subjectGroup, node.subjectGroupLabel ?? node.subjectGroup);
			if (node.subjectColor !== undefined) explicitColor.set(node.subjectGroup, node.subjectColor);
			explicitMembers.set(node.subjectGroup, []);
		}
		explicitMembers.get(node.subjectGroup)!.push(node.id);
	}
	if (explicitOrder.length > 0) {
		explicitOrder.forEach((gid, idx) => {
			const memberIds = explicitMembers.get(gid) ?? [];
			groups.push({
				id: gid,
				label: conciseGroupLabel(explicitLabel.get(gid) ?? gid),
				colorIndex: (explicitColor.get(gid) ?? idx) % GROUP_PALETTE_SIZE,
				nodeIds: memberIds,
			});
			for (const nid of memberIds) nodeGroup.set(nid, gid);
		});
		return { groups, nodeGroup, isMultiSubject: explicitOrder.length >= 2 };
	}

	const byId = new Map(nodes.map((n) => [n.id, n]));
	const children = buildChildrenMap(nodes, edges);

	// 2. Multi-course single crawl (e.g. crawled from FIT Moodle frontpage): group by top-most course nodes.
	const courseCandidates = nodes.filter(isCourseLikeNode);
	const courseCandidateIds = new Set(courseCandidates.map((n) => n.id));
	const topCourseRoots = courseCandidates.filter((node) => {
		let cur = node.parent;
		const seen = new Set<string>([node.id]);
		while (cur && !seen.has(cur)) {
			seen.add(cur);
			if (courseCandidateIds.has(cur)) return false;
			cur = byId.get(cur)?.parent ?? null;
		}
		return true;
	});
	if (topCourseRoots.length >= 2) {
		const rootSet = new Set(topCourseRoots.map((n) => n.id));
		topCourseRoots.forEach((root, idx) => {
			const blocked = new Set(rootSet);
			blocked.delete(root.id);
			const members = collectSubtree(root.id, children, blocked).filter((id) => !nodeGroup.has(id));
			if (members.length === 0) return;
			const gid = `group:${root.id}`;
			groups.push({
				id: gid,
				label: conciseGroupLabel(root.title || root.label),
				colorIndex: idx % GROUP_PALETTE_SIZE,
				nodeIds: members,
			});
			for (const id of members) nodeGroup.set(id, gid);
		});
		if (groups.length >= 2) return { groups, nodeGroup, isMultiSubject: true };
		groups.length = 0;
		nodeGroup.clear();
	}

	// 3. Single subject with multiple top-level sections or sub-branches under the root.
	const courseNode = nodes.find((n) => n.kind === "course") ?? null;
	if (courseNode) {
		let anchorId = courseNode.id;
		const directUnderCourse = (children.get(courseNode.id) ?? []).map((id) => byId.get(id)).filter((n): n is GraphNode => n !== undefined);
		// In crawl hierarchy mode, `course:*` often has a single depth-0 root web page -> branch from that root page.
		if (directUnderCourse.length === 1 && directUnderCourse[0]!.kind === "item") {
			const rootPageChildren = (children.get(directUnderCourse[0]!.id) ?? [])
				.map((id) => byId.get(id))
				.filter((n): n is GraphNode => n !== undefined && n.kind !== "attachment");
			if (rootPageChildren.length >= 2) anchorId = directUnderCourse[0]!.id;
		}

		const branchCandidates = (children.get(anchorId) ?? [])
			.map((id) => byId.get(id))
			.filter((n): n is GraphNode => n !== undefined && n.kind !== "attachment");

		// Prefer branches that are sections, collapsed parent clusters, or have their own children.
		const substantialBranches = branchCandidates.filter((n) => {
			if (n.kind === "section" || (n.collapsedCount ?? 0) > 0) return true;
			const kids = (children.get(n.id) ?? []).filter((cid) => byId.get(cid)?.kind !== "attachment");
			return kids.length > 0;
		});

		if (substantialBranches.length >= 2) {
			const branchIds = new Set(substantialBranches.map((n) => n.id));
			substantialBranches.forEach((branch, idx) => {
				const blocked = new Set(branchIds);
				blocked.delete(branch.id);
				blocked.add(courseNode.id);
				blocked.add(anchorId);
				const members = collectSubtree(branch.id, children, blocked).filter((id) => !nodeGroup.has(id));
				if (members.length === 0) return;
				const gid = `group:${branch.id}`;
				groups.push({
					id: gid,
					label: conciseGroupLabel(branch.title || branch.label),
					colorIndex: idx % GROUP_PALETTE_SIZE,
					nodeIds: members,
				});
				for (const id of members) nodeGroup.set(id, gid);
			});
			if (groups.length >= 2) return { groups, nodeGroup, isMultiSubject: false };
			groups.length = 0;
			nodeGroup.clear();
		}

		// 4. Fallback: single subject zone enclosing the whole subject.
		const allIds = nodes.map((n) => n.id);
		const gid = `group:${courseNode.id}`;
		groups.push({
			id: gid,
			label: conciseGroupLabel(courseNode.title || courseNode.label || "Subject"),
			colorIndex: 0,
			nodeIds: allIds,
		});
		for (const id of allIds) nodeGroup.set(id, gid);
	}

	return { groups, nodeGroup, isMultiSubject: false };
}

/** Andrew's monotone chain 2D convex hull (counter-clockwise). */
function convexHull(points: readonly PositionedPoint[]): PositionedPoint[] {
	if (points.length <= 2) return [...points];
	const sorted = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
	const cross = (o: PositionedPoint, a: PositionedPoint, b: PositionedPoint) =>
		(a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

	const lower: PositionedPoint[] = [];
	for (const p of sorted) {
		while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
		lower.push(p);
	}
	const upper: PositionedPoint[] = [];
	for (let i = sorted.length - 1; i >= 0; i--) {
		const p = sorted[i]!;
		while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
		upper.push(p);
	}
	lower.pop();
	upper.pop();
	return lower.concat(upper);
}

const fmt = (n: number): string => n.toFixed(1);

/** Closed smooth quadratic Bézier loop passing through edge midpoints of `hull`. */
function smoothClosedPath(hull: readonly PositionedPoint[]): string {
	const n = hull.length;
	if (n === 0) return "";
	if (n === 1) {
		const p = hull[0]!;
		return `M ${fmt(p.x)} ${fmt(p.y)} Z`;
	}
	const last = hull[n - 1]!;
	const first = hull[0]!;
	let d = `M ${fmt((last.x + first.x) / 2)} ${fmt((last.y + first.y) / 2)}`;
	for (let i = 0; i < n; i++) {
		const cur = hull[i]!;
		const next = hull[(i + 1) % n]!;
		d += ` Q ${fmt(cur.x)} ${fmt(cur.y)} ${fmt((cur.x + next.x) / 2)} ${fmt((cur.y + next.y) / 2)}`;
	}
	return `${d} Z`;
}

function circlePath(cx: number, cy: number, r: number): string {
	return `M ${fmt(cx - r)} ${fmt(cy)} A ${fmt(r)} ${fmt(r)} 0 1 0 ${fmt(cx + r)} ${fmt(cy)} A ${fmt(r)} ${fmt(r)} 0 1 0 ${fmt(cx - r)} ${fmt(cy)} Z`;
}

const RING_STEPS = 8;
const RING_COS = Array.from({ length: RING_STEPS }, (_, i) => Math.cos((i * 2 * Math.PI) / RING_STEPS));
const RING_SIN = Array.from({ length: RING_STEPS }, (_, i) => Math.sin((i * 2 * Math.PI) / RING_STEPS));
const INTERIOR_PRUNE_THRESHOLD = 20;

interface PaddedPoint {
	x: number;
	y: number;
	padR: number;
}

/**
 * Exact O(N) Akl-Toussaint disk filter: builds the convex hull of the 8 extremal centers and discards
 * any disk lying strictly inside that polygon by at least its own radius (which can never touch the
 * outer disk hull). Cuts convex hull inputs by ~90% on large clusters with zero approximation error.
 */
function filterBoundaryDisks(pts: readonly PaddedPoint[]): readonly PaddedPoint[] {
	if (pts.length <= INTERIOR_PRUNE_THRESHOLD) return pts;
	let minX = pts[0]!;
	let maxX = pts[0]!;
	let minY = pts[0]!;
	let maxY = pts[0]!;
	let minSum = pts[0]!;
	let maxSum = pts[0]!;
	let minDiff = pts[0]!;
	let maxDiff = pts[0]!;
	for (let i = 1; i < pts.length; i++) {
		const p = pts[i]!;
		if (p.x < minX.x) minX = p;
		if (p.x > maxX.x) maxX = p;
		if (p.y < minY.y) minY = p;
		if (p.y > maxY.y) maxY = p;
		const sum = p.x + p.y;
		if (sum < minSum.x + minSum.y) minSum = p;
		if (sum > maxSum.x + maxSum.y) maxSum = p;
		const diff = p.x - p.y;
		if (diff < minDiff.x - minDiff.y) minDiff = p;
		if (diff > maxDiff.x - maxDiff.y) maxDiff = p;
	}
	const poly = convexHull([minX, maxX, minY, maxY, minSum, maxSum, minDiff, maxDiff]);
	if (poly.length < 3) return pts;

	const edges: Array<{ ax: number; ay: number; dx: number; dy: number; len: number }> = [];
	for (let i = 0; i < poly.length; i++) {
		const a = poly[i]!;
		const b = poly[(i + 1) % poly.length]!;
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		const len = Math.hypot(dx, dy);
		if (len > 1e-6) edges.push({ ax: a.x, ay: a.y, dx, dy, len });
	}
	if (edges.length < 3) return pts;

	const kept: PaddedPoint[] = [];
	for (let i = 0; i < pts.length; i++) {
		const p = pts[i]!;
		let strictlyInside = true;
		for (let e = 0; e < edges.length; e++) {
			const edge = edges[e]!;
			const cross = edge.dx * (p.y - edge.ay) - edge.dy * (p.x - edge.ax);
			if (cross < edge.len * p.padR) {
				strictlyInside = false;
				break;
			}
		}
		if (!strictlyInside) kept.push(p);
	}
	return kept.length > 0 ? kept : pts;
}

/**
 * Computes smooth organic zone paths and label anchors for every group with positioned nodes.
 * Uses interior disk pruning + padded radial sample rings + convex hull + quadratic midpoint smoothing
 * so single nodes, pairs, collinear chains, and large clusters all produce clean blob silhouettes quickly.
 */
export function computeGroupZones(
	groups: readonly GraphGroup[],
	positions: ReadonlyMap<string, PositionedPoint>,
	radii: ReadonlyMap<string, number>,
	sizeMultiplier = 1,
): GroupZoneGeometry[] {
	const zones: GroupZoneGeometry[] = [];
	const pad = ZONE_BASE_PADDING + 8 * sizeMultiplier;

	for (const group of groups) {
		const pts: PaddedPoint[] = [];
		for (const id of group.nodeIds) {
			const pos = positions.get(id);
			if (!pos) continue;
			const r = (radii.get(id) ?? 12) * sizeMultiplier;
			pts.push({ x: pos.x, y: pos.y, padR: r + pad });
		}
		if (pts.length === 0) continue;

		let sumX = 0;
		let sumY = 0;
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (let i = 0; i < pts.length; i++) {
			const p = pts[i]!;
			sumX += p.x;
			sumY += p.y;
			const x0 = p.x - p.padR;
			const x1 = p.x + p.padR;
			const y0 = p.y - p.padR;
			const y1 = p.y + p.padR;
			if (x0 < minX) minX = x0;
			if (x1 > maxX) maxX = x1;
			if (y0 < minY) minY = y0;
			if (y1 > maxY) maxY = y1;
		}
		const cx = sumX / pts.length;
		const cy = sumY / pts.length;
		let radius = 0;
		for (let i = 0; i < pts.length; i++) {
			const p = pts[i]!;
			const d = Math.hypot(p.x - cx, p.y - cy) + p.padR;
			if (d > radius) radius = d;
		}

		let path: string;
		if (pts.length === 1) {
			path = circlePath(pts[0]!.x, pts[0]!.y, pts[0]!.padR);
		} else {
			const boundary = filterBoundaryDisks(pts);
			const samples: PositionedPoint[] = new Array(boundary.length * RING_STEPS);
			let write = 0;
			for (let i = 0; i < boundary.length; i++) {
				const p = boundary[i]!;
				for (let k = 0; k < RING_STEPS; k++) {
					samples[write++] = {
						x: p.x + RING_COS[k]! * p.padR,
						y: p.y + RING_SIN[k]! * p.padR,
					};
				}
			}
			const hull = convexHull(samples);
			path = smoothClosedPath(hull);
		}

		zones.push({
			group,
			cx,
			cy,
			radius,
			labelX: (minX + maxX) / 2,
			labelY: minY - ZONE_LABEL_GAP,
			path,
			minX,
			minY,
			maxX,
			maxY,
		});
	}

	return zones;
}

/** True when a group's bounding box intersects the visible world rect (for viewport culling). */
export function isZoneInRect(zone: GroupZoneGeometry, rect: WorldRect): boolean {
	return (
		zone.maxX >= rect.minX &&
		zone.minX <= rect.maxX &&
		zone.maxY >= rect.minY &&
		zone.minY - 36 <= rect.maxY
	);
}

/**
 * Viewport that centers `group` on a `width` x `height` canvas and scales it to fit (including its
 * zone padding + label). Never zooms in beyond `maxScale` so small subjects don't fill the screen.
 * Returns null when no node of the group has a position yet.
 */
export function centerGroupViewport(
	group: GraphGroup,
	positions: ReadonlyMap<string, PositionedPoint>,
	radii: ReadonlyMap<string, number>,
	width: number,
	height: number,
	sizeMultiplier = 1,
	padding = 48,
	maxScale = 1.4,
): Viewport | null {
	const [zone] = computeGroupZones([group], positions, radii, sizeMultiplier);
	if (!zone || width <= 0 || height <= 0) return null;
	const minY = zone.minY - 24; // leave room for the zone label above the blob
	const w = Math.max(1, zone.maxX - zone.minX);
	const h = Math.max(1, zone.maxY - minY);
	const scale = clampScale(Math.min((width - 2 * padding) / w, (height - 2 * padding) / h, maxScale));
	const cx = (zone.minX + zone.maxX) / 2;
	const cy = (minY + zone.maxY) / 2;
	return { scale, tx: width / 2 - cx * scale, ty: height / 2 - cy * scale };
}
