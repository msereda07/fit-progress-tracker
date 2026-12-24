// Pure node coloring, parent-to-child inheritance, contrast ink, and stable key helpers for the Study Graph.
// Must not import "obsidian": unit-tested directly in Node.

import type { GraphNode } from "./graph-layout";

export interface ColorPreset {
	readonly name: string;
	readonly hex: string;
}

/** Curated swatch palette tuned for both Obsidian light and dark themes. */
export const NODE_COLOR_PRESETS: readonly ColorPreset[] = [
	{ name: "Red", hex: "#e05252" },
	{ name: "Orange", hex: "#e88b3a" },
	{ name: "Yellow", hex: "#e5c04a" },
	{ name: "Green", hex: "#4caf6e" },
	{ name: "Teal", hex: "#2ea89c" },
	{ name: "Cyan", hex: "#38a9d6" },
	{ name: "Blue", hex: "#4d82e8" },
	{ name: "Indigo", hex: "#6f6ae8" },
	{ name: "Purple", hex: "#a463d8" },
	{ name: "Pink", hex: "#dc5f9c" },
	{ name: "Brown", hex: "#a07458" },
	{ name: "Slate", hex: "#7d8899" },
];

/** Sentinel stored in `nodeColors` when a node (and its uncolored children) is explicitly reset to default under a colored ancestor. */
export const RESET_COLOR_VALUE = "none";

export interface ColorScopeContext {
	readonly semester: string;
	readonly subject: string;
}

export interface ResolvedNodeColor {
	/** Effective normalized `#rrggbb` hex color (own or inherited from closest colored ancestor). */
	readonly color: string;
	/** True when this node has its own explicit color; false when inherited from an ancestor. */
	readonly explicit: boolean;
	/** Node ID of the ancestor providing the color when inherited; null when explicit. */
	readonly sourceNodeId: string | null;
	/** Display label of the ancestor providing the color when inherited; null when explicit. */
	readonly sourceLabel: string | null;
	/** High-contrast foreground color for icons and hub labels inside filled node shapes. */
	readonly ink: "#111111" | "#ffffff";
}

const HEX_SHORT = /^#([0-9a-f]{3})$/i;
const HEX_FULL = /^#([0-9a-f]{6})$/i;
const MULTI_PREFIX = /^subj:[^:]+::/;

/** Normalizes `#rgb` or `#rrggbb` to lowercase `#rrggbb`; returns null for invalid values. */
export function normalizeHexColor(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	const full = HEX_FULL.exec(trimmed);
	if (full) return `#${full[1]!.toLowerCase()}`;
	const short = HEX_SHORT.exec(trimmed);
	if (short) {
		const [r, g, b] = short[1]!.toLowerCase().split("");
		return `#${r}${r}${g}${g}${b}${b}`;
	}
	return null;
}

/** True when `raw` is the explicit reset-to-default sentinel (`"none"`). */
export function isResetColorValue(raw: unknown): boolean {
	return typeof raw === "string" && raw.trim().toLowerCase() === RESET_COLOR_VALUE;
}

/** Sanitizes a persisted `nodeColors` map, dropping invalid keys or non-hex/non-reset values. */
export function parseNodeColors(raw: unknown): Record<string, string> {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (key.trim() === "") continue;
		if (isResetColorValue(value)) {
			out[key] = RESET_COLOR_VALUE;
			continue;
		}
		const hex = normalizeHexColor(value);
		if (hex !== null) out[key] = hex;
	}
	return out;
}

function srgbToLinear(channel: number): number {
	const c = channel / 255;
	return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG-luminance contrast foreground (`#111111` on bright fills, `#ffffff` on medium/dark fills). */
export function contrastInk(hex: string): "#111111" | "#ffffff" {
	const normalized = normalizeHexColor(hex);
	if (!normalized) return "#ffffff";
	const r = parseInt(normalized.slice(1, 3), 16);
	const g = parseInt(normalized.slice(3, 5), 16);
	const b = parseInt(normalized.slice(5, 7), 16);
	const luminance = 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
	return luminance > 0.42 ? "#111111" : "#ffffff";
}

/**
 * Stable subject-scoped persistence key for any graph node (course, section, item, link, attachment).
 * Identical across single-subject and multi-subject views so colors carry over seamlessly.
 */
export function nodeColorKey(
	node: Pick<GraphNode, "id" | "kind" | "section" | "itemId" | "address" | "linkId" | "url" | "subjectContext" | "colorId">,
	fallbackContext: ColorScopeContext | null,
): string {
	const ctx = node.subjectContext ?? fallbackContext;
	const scope = ctx && ctx.subject !== "__all__" ? `${ctx.semester}/${ctx.subject}` : "";
	const localId = node.id.replace(MULTI_PREFIX, "");

	let localKey: string;
	switch (node.kind) {
		case "course":
			localKey = "course";
			break;
		case "section":
			localKey = `section:${node.section ?? localId}`;
			break;
		case "item":
			localKey = `item:${node.itemId ?? node.address ?? localId}`;
			break;
		case "external":
			localKey = `link:${node.linkId ?? node.url ?? localId}`;
			break;
		case "attachment":
			localKey = `attachment:${node.colorId ?? localId}`;
			break;
	}
	return scope ? `${scope}::${localKey}` : localKey;
}

function buildChildrenMap(nodes: readonly GraphNode[]): Map<string, GraphNode[]> {
	const childrenByParent = new Map<string, GraphNode[]>();
	for (const node of nodes) {
		if (node.parent === null) continue;
		const list = childrenByParent.get(node.parent);
		if (list) list.push(node);
		else childrenByParent.set(node.parent, [node]);
	}
	return childrenByParent;
}

/**
 * Resolves effective colors for every node in `nodes`:
 * - A node with its own explicit hex color uses it (overriding any ancestor).
 * - A node with an explicit `"none"` reset uses default theme styling and stops ancestor inheritance for its uncolored descendants.
 * - A node with no entry inherits the color of its closest colored ancestor.
 * - Uncolored nodes with no colored ancestors are omitted (using default graph theme styling).
 */
export function resolveNodeColors(
	nodes: readonly GraphNode[],
	explicitColors: Readonly<Record<string, string>>,
	fallbackContext: ColorScopeContext | null,
): Map<string, ResolvedNodeColor> {
	const result = new Map<string, ResolvedNodeColor>();
	if (nodes.length === 0 || Object.keys(explicitColors).length === 0) return result;

	const byId = new Map<string, GraphNode>(nodes.map((n) => [n.id, n]));
	const memo = new Map<string, ResolvedNodeColor | null>();
	const visiting = new Set<string>();

	const resolve = (node: GraphNode): ResolvedNodeColor | null => {
		const cached = memo.get(node.id);
		if (cached !== undefined) return cached;
		if (visiting.has(node.id)) return null;
		visiting.add(node.id);

		const key = nodeColorKey(node, fallbackContext);
		const rawEntry = explicitColors[key];
		if (isResetColorValue(rawEntry)) {
			memo.set(node.id, null);
			visiting.delete(node.id);
			return null;
		}
		const ownHex = normalizeHexColor(rawEntry);
		if (ownHex !== null) {
			const resolved: ResolvedNodeColor = {
				color: ownHex,
				explicit: true,
				sourceNodeId: null,
				sourceLabel: null,
				ink: contrastInk(ownHex),
			};
			memo.set(node.id, resolved);
			visiting.delete(node.id);
			return resolved;
		}

		const parent = node.parent !== null ? byId.get(node.parent) : undefined;
		const inherited = parent ? resolve(parent) : null;
		if (inherited !== null && parent) {
			const resolved: ResolvedNodeColor = {
				color: inherited.color,
				explicit: false,
				sourceNodeId: inherited.explicit ? parent.id : inherited.sourceNodeId,
				sourceLabel: inherited.explicit ? (parent.fullLabel ?? parent.label) : inherited.sourceLabel,
				ink: inherited.ink,
			};
			memo.set(node.id, resolved);
			visiting.delete(node.id);
			return resolved;
		}

		memo.set(node.id, null);
		visiting.delete(node.id);
		return null;
	};

	for (const node of nodes) {
		const resolved = resolve(node);
		if (resolved !== null) result.set(node.id, resolved);
	}
	return result;
}

/** Returns the effective color of `nodeId`'s parent (or null if the parent is uncolored / absent). */
export function resolveParentColor(
	nodeId: string,
	nodes: readonly GraphNode[],
	explicitColors: Readonly<Record<string, string>>,
	fallbackContext: ColorScopeContext | null,
): { color: ResolvedNodeColor; parentLabel: string } | null {
	const node = nodes.find((n) => n.id === nodeId);
	if (!node || node.parent === null) return null;
	const parent = nodes.find((n) => n.id === node.parent);
	if (!parent) return null;
	const nodeKey = nodeColorKey(node, fallbackContext);
	let colorsWithoutSelf = explicitColors;
	if (nodeKey in explicitColors) {
		const copy = { ...explicitColors };
		delete copy[nodeKey];
		colorsWithoutSelf = copy;
	}
	const resolved = resolveNodeColors(nodes, colorsWithoutSelf, fallbackContext).get(parent.id);
	if (!resolved) return null;
	return { color: resolved, parentLabel: parent.fullLabel ?? parent.label };
}

/**
 * Returns IDs of descendants currently affected by `rootId`'s color (i.e. descendants that receive their color
 * through `rootId` because neither they nor any intermediate ancestor between `rootId` and them has an explicit
 * color or reset override). Returns `[]` if `rootId` itself has no effective color.
 */
export function affectedColorDescendantIds(
	rootId: string,
	nodes: readonly GraphNode[],
	explicitColors: Readonly<Record<string, string>>,
	fallbackContext: ColorScopeContext | null,
): string[] {
	const resolved = resolveNodeColors(nodes, explicitColors, fallbackContext);
	if (!resolved.has(rootId)) return [];

	const childrenByParent = buildChildrenMap(nodes);
	const affected: string[] = [];
	const visited = new Set<string>([rootId]);
	const queue = [...(childrenByParent.get(rootId) ?? [])];

	while (queue.length > 0) {
		const current = queue.shift()!;
		if (visited.has(current.id)) continue;
		visited.add(current.id);
		const entry = explicitColors[nodeColorKey(current, fallbackContext)];
		// Stop at any descendant that has its own explicit color or explicit reset override.
		if (normalizeHexColor(entry) !== null || isResetColorValue(entry)) continue;
		affected.push(current.id);
		for (const child of childrenByParent.get(current.id) ?? []) {
			if (!visited.has(child.id)) queue.push(child);
		}
	}
	return affected;
}

/**
 * Assigns `rawHex` to `rootId`. Uncolored descendants inherit it; any descendant that was previously reset to
 * default (`"none"`) without an explicit colored ancestor between `rootId` and it has its `"none"` cleared so
 * it adopts the newly selected color, while descendants with their own explicit color remain untouched.
 */
export function setNodeColorMap(
	rootId: string,
	rawHex: string,
	nodes: readonly GraphNode[],
	explicitColors: Readonly<Record<string, string>>,
	fallbackContext: ColorScopeContext | null,
): Record<string, string> {
	const hex = normalizeHexColor(rawHex);
	if (!hex) return { ...explicitColors };
	const root = nodes.find((n) => n.id === rootId);
	if (!root) return { ...explicitColors };

	const next: Record<string, string> = { ...explicitColors, [nodeColorKey(root, fallbackContext)]: hex };
	const childrenByParent = buildChildrenMap(nodes);
	const visited = new Set<string>([rootId]);
	const queue = [...(childrenByParent.get(rootId) ?? [])];

	while (queue.length > 0) {
		const current = queue.shift()!;
		if (visited.has(current.id)) continue;
		visited.add(current.id);
		const key = nodeColorKey(current, fallbackContext);
		const entry = next[key];
		// Children with their own explicit color keep it (and protect their own subtrees).
		if (normalizeHexColor(entry) !== null) continue;
		// Children currently uncolored via a previous reset ("none") have no color, so adopt the newly chosen parent color.
		if (isResetColorValue(entry)) delete next[key];
		for (const child of childrenByParent.get(current.id) ?? []) {
			if (!visited.has(child.id)) queue.push(child);
		}
	}
	return next;
}

/**
 * Resets color to default (no color) for `rootId` AND all children/descendants it affected, while preserving
 * any descendant that has its own explicit color (and its subtree).
 * - If `rootId` sits under a colored ancestor, stores `"none"` on `rootId` to stop inheritance for `rootId`
 *   and its affected descendants.
 * - Otherwise removes `rootId`'s entry and prunes any redundant `"none"` entries among its affected descendants.
 */
export function resetNodeColorMap(
	rootId: string,
	nodes: readonly GraphNode[],
	explicitColors: Readonly<Record<string, string>>,
	fallbackContext: ColorScopeContext | null,
): Record<string, string> {
	const root = nodes.find((n) => n.id === rootId);
	if (!root) return { ...explicitColors };

	const rootKey = nodeColorKey(root, fallbackContext);
	const parentColor = resolveParentColor(rootId, nodes, explicitColors, fallbackContext);
	const next: Record<string, string> = { ...explicitColors };

	if (parentColor !== null) {
		next[rootKey] = RESET_COLOR_VALUE;
	} else {
		delete next[rootKey];
	}

	// Prune redundant "none" overrides on descendants reachable without crossing an explicit hex color.
	const childrenByParent = buildChildrenMap(nodes);
	const visited = new Set<string>([rootId]);
	const queue = [...(childrenByParent.get(rootId) ?? [])];
	while (queue.length > 0) {
		const current = queue.shift()!;
		if (visited.has(current.id)) continue;
		visited.add(current.id);
		const key = nodeColorKey(current, fallbackContext);
		const entry = next[key];
		if (normalizeHexColor(entry) !== null) continue;
		if (isResetColorValue(entry)) delete next[key];
		for (const child of childrenByParent.get(current.id) ?? []) {
			if (!visited.has(child.id)) queue.push(child);
		}
	}
	return next;
}

/** Clears `rootId`'s own color/reset override so `rootId` (and its uncolored descendants) inherit from its parent again. */
export function inheritParentColorMap(
	rootId: string,
	nodes: readonly GraphNode[],
	explicitColors: Readonly<Record<string, string>>,
	fallbackContext: ColorScopeContext | null,
): Record<string, string> {
	const root = nodes.find((n) => n.id === rootId);
	if (!root) return { ...explicitColors };
	const rootKey = nodeColorKey(root, fallbackContext);
	if (!(rootKey in explicitColors)) return { ...explicitColors };
	const next: Record<string, string> = { ...explicitColors };
	delete next[rootKey];
	return next;
}

/** Counts how many nodes in `nodes` have an explicit hex color entry in `explicitColors`. */
export function countExplicitColorsInGraph(
	nodes: readonly GraphNode[],
	explicitColors: Readonly<Record<string, string>>,
	fallbackContext: ColorScopeContext | null,
): number {
	const seen = new Set<string>();
	let count = 0;
	for (const node of nodes) {
		const key = nodeColorKey(node, fallbackContext);
		if (seen.has(key)) continue;
		seen.add(key);
		if (normalizeHexColor(explicitColors[key]) !== null) count++;
	}
	return count;
}

/** True when any node in `nodes` has a saved color or reset entry in `explicitColors`. */
export function hasAnyColorEntryInGraph(
	nodes: readonly GraphNode[],
	explicitColors: Readonly<Record<string, string>>,
	fallbackContext: ColorScopeContext | null,
): boolean {
	for (const node of nodes) {
		if (nodeColorKey(node, fallbackContext) in explicitColors) return true;
	}
	return false;
}
