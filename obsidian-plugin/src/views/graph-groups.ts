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
	if (nodes.length === 0) return { groups, nodeGroup };

	// 1. Explicit subject groups (multi-subject / semester view).
	const explicitOrder: string[] = [];
	const explicitLabel = new Map<string, string>();
	const explicitMembers = new Map<string, string[]>();
	for (const node of nodes) {
		if (!node.subjectGroup) continue;
		if (!explicitMembers.has(node.subjectGroup)) {
			explicitOrder.push(node.subjectGroup);
			explicitLabel.set(node.subjectGroup, node.subjectGroupLabel ?? node.subjectGroup);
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
				colorIndex: idx % GROUP_PALETTE_SIZE,
				nodeIds: memberIds,
			});
			for (const nid of memberIds) nodeGroup.set(nid, gid);
		});
		return { groups, nodeGroup };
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
		if (groups.length >= 2) return { groups, nodeGroup };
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

		// Prefer branches that are sections or have their own children so single stray links don't become tiny noisy blobs.
		const substantialBranches = branchCandidates.filter((n) => {
			if (n.kind === "section") return true;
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
			if (groups.length >= 2) return { groups, nodeGroup };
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

	return { groups, nodeGroup };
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

const RING_ANGLES = Array.from({ length: 12 }, (_, i) => (i * 2 * Math.PI) / 12);

/**
 * Computes smooth organic zone paths and label anchors for every group with positioned nodes.
 * Uses padded radial sample rings around each node + convex hull + quadratic midpoint smoothing
 * so single nodes, pairs, collinear chains, and large clusters all produce clean blob silhouettes.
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
		const pts: Array<{ x: number; y: number; padR: number }> = [];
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
		for (const p of pts) {
			sumX += p.x;
			sumY += p.y;
			minX = Math.min(minX, p.x - p.padR);
			maxX = Math.max(maxX, p.x + p.padR);
			minY = Math.min(minY, p.y - p.padR);
			maxY = Math.max(maxY, p.y + p.padR);
		}
		const cx = sumX / pts.length;
		const cy = sumY / pts.length;
		let radius = 0;
		for (const p of pts) {
			radius = Math.max(radius, Math.hypot(p.x - cx, p.y - cy) + p.padR);
		}

		let path: string;
		if (pts.length === 1) {
			path = circlePath(pts[0]!.x, pts[0]!.y, pts[0]!.padR);
		} else {
			const samples: PositionedPoint[] = [];
			for (const p of pts) {
				for (const angle of RING_ANGLES) {
					samples.push({
						x: p.x + Math.cos(angle) * p.padR,
						y: p.y + Math.sin(angle) * p.padR,
					});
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
