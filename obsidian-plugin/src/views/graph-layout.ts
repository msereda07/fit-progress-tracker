// Pure layout + viewport maths for the study graph. Must not import "obsidian".
// Input is the `list-items` snapshot (TOML-authoritative); output is a fixed,
// deterministic, source-order radial tree: course hub -> (sections ->) items -> children / links / attachments.

import { itemDisplayTitle, linkDisplayTitle } from "../../../packages/core/src/shared/names";
import { classifyPath, normalizeContentType } from "../../../packages/core/src/shared/whitelist";
import type { CompletionState, GraphLink, Int, Item, ListItemsResult, NoteLinks, Section } from "../contract";
import { toNumber } from "../num";
import { ratingFromPages } from "../page-count";
import { formatBytes, remotePath } from "../shared-model";
import { GENERAL } from "../../../packages/core/src/storage/adopt-scan";

export type GraphNodeKind = "course" | "section" | "item" | "attachment" | "external";
export type GraphTone = "course" | "section" | "done" | "working" | "todo" | "unrated" | "attachment" | "gray";

/** The 6 content types rendered on the graph with Obsidian-style (Lucide) icons. */
export type NodeType = "doc" | "web" | "img" | "code" | "video" | "link";

export const NODE_TYPES: readonly NodeType[] = ["doc", "web", "img", "code", "video", "link"];

export interface NodeTypeInfo {
	label: string;
	/** Obsidian / Lucide icon name (passed to `setIcon`). */
	icon: string;
}

export const NODE_TYPE_INFO: Readonly<Record<NodeType, NodeTypeInfo>> = {
	doc: { label: "Document", icon: "file-text" },
	web: { label: "Web page", icon: "globe" },
	img: { label: "Image", icon: "image" },
	code: { label: "Code", icon: "code" },
	video: { label: "Video", icon: "video" },
	link: { label: "Link", icon: "link" },
};

export interface SvgPrimitive {
	tag: "path" | "circle" | "rect" | "polyline" | "line";
	attrs: Record<string, string | number>;
}

/** Exact Lucide 24x24 icon primitives for inline SVG rendering inside graph nodes. */
export const NODE_TYPE_SVG: Readonly<Record<NodeType, readonly SvgPrimitive[]>> = {
	doc: [
		{ tag: "path", attrs: { d: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" } },
		{ tag: "path", attrs: { d: "M14 2v4a2 2 0 0 0 2 2h4" } },
		{ tag: "path", attrs: { d: "M10 9H8" } },
		{ tag: "path", attrs: { d: "M16 13H8" } },
		{ tag: "path", attrs: { d: "M16 17H8" } },
	],
	web: [
		{ tag: "circle", attrs: { cx: 12, cy: 12, r: 10 } },
		{ tag: "path", attrs: { d: "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" } },
		{ tag: "path", attrs: { d: "M2 12h20" } },
	],
	img: [
		{ tag: "rect", attrs: { width: 18, height: 18, x: 3, y: 3, rx: 2, ry: 2 } },
		{ tag: "circle", attrs: { cx: 9, cy: 9, r: 2 } },
		{ tag: "path", attrs: { d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" } },
	],
	code: [
		{ tag: "polyline", attrs: { points: "16 18 22 12 16 6" } },
		{ tag: "polyline", attrs: { points: "8 6 2 12 8 18" } },
	],
	video: [
		{ tag: "path", attrs: { d: "m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" } },
		{ tag: "rect", attrs: { x: 2, y: 6, width: 14, height: 12, rx: 2 } },
	],
	link: [
		{ tag: "path", attrs: { d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" } },
		{ tag: "path", attrs: { d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" } },
	],
};

export type NodeShape = "circle" | "square" | "diamond";

/** Web pages are circles, downloaded file types rounded squares, links diamonds. */
export function nodeShape(type: NodeType): NodeShape {
	if (type === "web") return "circle";
	if (type === "link") return "diamond";
	return "square";
}

/** Classify a work item, attachment, or link into one of the 6 content types. */
export function nodeType(path: string | null, url: string | null, explicit?: string | null): NodeType {
	if (explicit !== undefined && explicit !== null) {
		const normalized = normalizeContentType(explicit);
		if (normalized !== undefined) return normalized;
	}
	return classifyPath(path, url);
}

export type GraphFilter = "all" | "todo" | "working" | "done" | "unrated";

export interface GraphNode {
	id: string;
	kind: GraphNodeKind;
	/** Text drawn next to the node (truncated for items/links). */
	label: string;
	/** Untruncated display label (used by the graph's Max text width setting). */
	fullLabel?: string;
	/** Untruncated text for tooltips. */
	title: string;
	x: number;
	y: number;
	r: number;
	tone: GraphTone;
	/** Unrated items and gray/unfetched links: dashed outline. */
	dashed: boolean;
	/** True for items out of crawl range / unfetched / deleted links (rendered gray; second-click imports). */
	gray?: boolean;
	/** Effective rating 1..10, null when unrated. A hand-edited manifest can hold any integer, kept exact. */
	rating: Int | null;
	state: CompletionState | null;
	/** Section id for section/item/attachment nodes. */
	section: string | null;
	/** `--item` selector for item nodes. */
	address: string | null;
	/** Manifest item id (`item.id`), used for deleteNode / removeItem. */
	itemId?: string | null;
	/** Manifest link id (`[[links]]`), used for selection / removal / import. */
	linkId?: string | null;
	/** Manifest parent item or link id (for `import-node --parent`). */
	parentItemId?: string | null;
	/** Numeric path within the section (item nodes). */
	number: string | null;
	/** Subject-relative note path (item nodes) or attachment path. */
	path: string | null;
	/** Item nodes: subject-relative paths of its documents, see `itemFiles`. */
	files?: string[];
	/** Pages of these documents, once they are counted. */
	pages?: number;
	/** Complexity the pages suggest while the item is unrated. It sizes the node and is never a rating. */
	estimate?: number;
	parent: string | null;
	/** Section nodes: the notes a click opens (see `sectionTarget`). */
	links?: SectionLinks;
	/** Item, attachment and external/gray nodes. */
	type?: NodeType;
	/** External/gray nodes and crawled items: the source URL. */
	url?: string;
	/** Why a gray link node was not imported ("depth", "url_whitelist", "type_whitelist", "deleted", "removed", "external"). */
	reason?: string;
	/** True when newly discovered by a depth-1 preview scan or freshly imported in this session. */
	isNew?: boolean;
	/** True for transient preview nodes added by a first-click depth-1 scan before import. */
	preview?: boolean;
	/** Optional explicit subject group id (used in multi-subject views for background zones & inter-subject repulsion). */
	subjectGroup?: string;
	/** Human-readable group name displayed on the background gradient zone. */
	subjectGroupLabel?: string;
	/** Owning subject metadata so multi-subject graphs open notes, scan, import, and delete against the right subject. */
	subjectContext?: { semester: string; subject: string; folder: string };
	/** Palette slot of the subject on the map; it stays the same whichever subjects are shown. */
	subjectColor?: number;
	/** Number of hidden descendant nodes currently collapsed into this parent node. */
	collapsedCount?: number;
	/** Attachments: the name their saved color has in the settings. */
	colorId?: string;
}

export interface SectionLinks {
	/** Section-hub note of a Moodle section. */
	hub: string | null;
	/** Resolved page's section: the note that links the page, and the `<a id>` anchor there. */
	foundIn: string | null;
	foundAnchor: string | null;
	/** Resolved page's section: the page's own note, and its URL. */
	page: string | null;
	url: string | null;
}

/** A note to open and where in it: the line holding `<a id="anchor">`, else the one holding `url`, else the top. */
export interface NoteTarget {
	path: string;
	anchor: string | null;
	url: string | null;
}

/**
 * What a section node opens. Click: a Moodle section its hub; a resolved page's section the note where the page was
 * found (at its link), else its parent section's hub, else the page. A crawled HTML page-section (`hub === null`,
 * `page === null`, `foundIn !== null`) points directly to its `<a id="sec-..."></a>` anchor in the original page note.
 */
export function sectionTarget(node: GraphNode, nodes: ReadonlyMap<string, GraphNode>, double: boolean): NoteTarget | null {
	const links = node.links;
	if (node.kind !== "section" || links === undefined) return null;
	const at = (path: string | null, anchor: string | null = null): NoteTarget | null => (path === null ? null : { path, anchor, url: links.url });
	if (links.page === null) return at(links.hub) ?? at(links.foundIn, links.foundAnchor);
	if (double) return at(links.page);
	const parentHub = node.parent === null ? null : (nodes.get(node.parent)?.links?.hub ?? null);
	return at(links.foundIn, links.foundAnchor) ?? at(parentHub) ?? at(links.page);
}

/** 0-based line of `target` in a note's text: its `<a id>` anchor, else its URL; null for the top of the note. */
export function targetLine(text: string, target: NoteTarget): number | null {
	const lines = text.split("\n");
	const find = (needle: string | null): number | null => {
		if (needle === null) return null;
		const at = lines.findIndex((l) => l.includes(needle));
		return at < 0 ? null : at;
	};
	return find(target.anchor === null ? null : `<a id="${target.anchor}"></a>`) ?? find(target.url);
}

export interface GraphEdge {
	id: string;
	from: string;
	to: string;
}

export interface GraphBounds {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

export interface GraphLayout {
	nodes: GraphNode[];
	edges: GraphEdge[];
	bounds: GraphBounds;
}

export const COURSE_RADIUS = 32;
export const SECTION_RADIUS = 21;
export const ATTACHMENT_RADIUS = 5;
export const UNRATED_RADIUS = 12;
export const EXTERNAL_RADIUS = 12;
export const MIN_RATING = 1;
export const MAX_RATING = 10;

const SECTION_RING_MIN = 150;
const SECTION_SPACING = 120;
const ITEM_RING_GAP = 130;
const ITEM_SPACING_MIN = 64;
const ITEM_SPACING_PAD = 28;
const ATTACHMENT_DISTANCE = 26;
const ATTACHMENT_FAN = 0.6;
const EXTERNAL_DISTANCE = 62;
const EXTERNAL_FAN = 0.42;
const LABEL_MAX = 18;
const LABEL_HALF_WIDTH = 64;
const LABEL_HEIGHT = 26;

/** Node radius: 10 + 2 * rating for rated items (12..30), fixed 12 when unrated. */
export function nodeRadius(rating: Int | null): number {
	if (rating === null) return UNRATED_RADIUS;
	return 10 + 2 * Math.min(MAX_RATING, Math.max(MIN_RATING, Math.round(toNumber(rating))));
}

/**
 * A parent item has no rating of its own; its size follows the mean of its rated
 * subtasks (progress.total_weight / progress.rated_items). Null when nothing is rated.
 */
export function effectiveRating(item: Item): Int | null {
	if (item.rating !== null) return item.rating;
	const progress = item.progress;
	if (progress && progress.rated_items > 0) {
		const mean = Math.round(toNumber(progress.total_weight) / toNumber(progress.rated_items));
		return Math.min(MAX_RATING, Math.max(MIN_RATING, mean));
	}
	return null;
}

export function truncateLabel(text: string, max = LABEL_MAX): string {
	const chars = Array.from(text);
	return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

function itemTone(state: CompletionState, rated: boolean): GraphTone {
	if (state === "done") return "done";
	if (!rated) return "unrated";
	return state === "working" ? "working" : "todo";
}

const round = (n: number): number => Math.round(n * 100) / 100;

interface SectionGroup {
	id: string;
	title: string;
	items: Item[];
	section: Section | null;
}

function groupSections(data: ListItemsResult): SectionGroup[] {
	const groups = new Map<string, SectionGroup>();
	for (const section of data.sections) groups.set(section.id, { id: section.id, title: section.title, items: [], section });
	for (const item of data.items) {
		let group = groups.get(item.section);
		if (!group) {
			group = { id: item.section, title: item.section, items: [], section: null };
			groups.set(item.section, group);
		}
		group.items.push(item);
	}
	return [...groups.values()];
}

function itemSpacing(item: Item): number {
	return Math.max(ITEM_SPACING_MIN, 2 * nodeRadius(effectiveRating(item)) + ITEM_SPACING_PAD);
}

function isPageSection(section: Section): boolean {
	return section.id.startsWith("page-section-") || section.parent_item != null;
}

/** True when this subject uses a generic crawl hierarchy (with optional page-section hubs) rather than multi-section buckets. */
function isCrawlHierarchy(data: ListItemsResult): boolean {
	if (data.shared !== undefined) return false; // its sections are folders
	if (
		data.sections.some((s) => s.id.startsWith("crawl-")) &&
		data.sections.every((s) => s.id.startsWith("crawl-") || isPageSection(s))
	) {
		return true;
	}
	if (data.sections.length <= 1 && data.items.some((item) => item.parent != null)) return true;
	if (data.sections.length === 1 && data.items.length === 0 && (data.links?.length ?? 0) > 0) return true;
	return false;
}

function addAttachments(nodes: GraphNode[], edges: GraphEdge[], item: Item, itemNodeId: string, x: number, y: number, r: number, angle: number): void {
	const attachments = item.attachments;
	attachments.forEach((attachment, k) => {
		const attachmentAngle = angle + (k - (attachments.length - 1) / 2) * ATTACHMENT_FAN;
		const distance = r + ATTACHMENT_DISTANCE;
		const attachmentId = `attachment:${itemNodeId}:${attachment.id ?? `#${k}`}`;
		nodes.push({
			id: attachmentId,
			kind: "attachment",
			label: "",
			title: attachment.path ?? attachment.source_url ?? attachment.id ?? "",
			x: round(x + distance * Math.cos(attachmentAngle)),
			y: round(y + distance * Math.sin(attachmentAngle)),
			r: ATTACHMENT_RADIUS,
			tone: "attachment",
			dashed: false,
			rating: null,
			state: null,
			section: item.section,
			address: null,
			number: null,
			path: attachment.path,
			parent: itemNodeId,
			type: nodeType(attachment.path, attachment.source_url),
			colorId: `attachment:item:${item.section}:${item.number}:${attachment.id ?? `#${k}`}`,
		});
		edges.push({ id: `${itemNodeId}>${attachmentId}`, from: itemNodeId, to: attachmentId });
	});
}

function itemKey(item: Item): string {
	return item.id ?? `${item.section}:${item.number}`;
}

/** The files of an item: its own and its attachments, each once. */
export function itemFiles(item: Pick<Item, "path" | "attachments">): string[] {
	return [...new Set([item.path, ...item.attachments.map((a) => a.path)])].filter((path) => path !== null);
}

/** By id and not by place in the section, so a node keeps its position when an item before it comes or goes. */
const itemNodeId = (item: Item): string => `item:${itemKey(item)}`;

type CrawlTreeEntry =
	| { kind: "item"; key: string; nodeId: string; item: Item }
	| { kind: "section"; key: string; nodeId: string; section: Section };

function entrySpacing(entry: CrawlTreeEntry): number {
	return entry.kind === "item"
		? itemSpacing(entry.item)
		: Math.max(ITEM_SPACING_MIN, 2 * SECTION_RADIUS + ITEM_SPACING_PAD);
}

function buildCrawlItemTree(nodes: GraphNode[], edges: GraphEdge[], data: ListItemsResult, courseId: string): Map<string, string> {
	const manifestIdToNodeId = new Map<string, string>();
	const itemKeyToEntry = new Map<string, CrawlTreeEntry>();
	const pageSectionById = new Map<string, Section>();
	const entryByKey = new Map<string, CrawlTreeEntry>();
	const allEntries: CrawlTreeEntry[] = [];

	for (const item of data.items) {
		const idKey = itemKey(item);
		const nodeId = itemNodeId(item);
		manifestIdToNodeId.set(idKey, nodeId);
		const entry: CrawlTreeEntry = { kind: "item", key: `i:${idKey}`, nodeId, item };
		itemKeyToEntry.set(idKey, entry);
		entryByKey.set(entry.key, entry);
		allEntries.push(entry);
	}
	for (const section of data.sections) {
		if (!isPageSection(section)) continue;
		pageSectionById.set(section.id, section);
		const entry: CrawlTreeEntry = { kind: "section", key: `s:${section.id}`, nodeId: `section:${section.id}`, section };
		entryByKey.set(entry.key, entry);
		allEntries.push(entry);
	}

	const rawParentKey = (entry: CrawlTreeEntry): string | null => {
		if (entry.kind === "section") {
			const pItem = entry.section.parent_item ?? null;
			if (pItem && itemKeyToEntry.has(pItem)) return `i:${pItem}`;
			const pSec = entry.section.parent ?? null;
			if (pSec && pageSectionById.has(pSec)) return `s:${pSec}`;
			return null;
		}
		const pItem = entry.item.parent ?? null;
		if (pItem && itemKeyToEntry.has(pItem)) return `i:${pItem}`;
		if (pageSectionById.has(entry.item.section)) return `s:${entry.item.section}`;
		return null;
	};

	const hasAncestor = (startKey: string, targetKey: string): boolean => {
		let cursor: string | null = startKey;
		const seen = new Set<string>();
		while (cursor && !seen.has(cursor)) {
			if (cursor === targetKey) return true;
			seen.add(cursor);
			const e = entryByKey.get(cursor);
			cursor = e ? rawParentKey(e) : null;
		}
		return false;
	};

	const childrenOf = new Map<string, CrawlTreeEntry[]>();
	const roots: CrawlTreeEntry[] = [];
	for (const entry of allEntries) {
		const parentKey = rawParentKey(entry);
		if (parentKey && entryByKey.has(parentKey) && parentKey !== entry.key && !hasAncestor(parentKey, entry.key)) {
			const list = childrenOf.get(parentKey) ?? [];
			list.push(entry);
			childrenOf.set(parentKey, list);
		} else {
			roots.push(entry);
		}
	}

	const leafWeight = new Map<string, number>();
	const computeWeight = (entry: CrawlTreeEntry): number => {
		const children = childrenOf.get(entry.key) ?? [];
		const w = children.length === 0 ? 1 : children.reduce((sum, c) => sum + computeWeight(c), 0);
		leafWeight.set(entry.key, w);
		return w;
	};
	for (const root of roots) computeWeight(root);

	const depthEntries = new Map<number, CrawlTreeEntry[]>();
	const collectDepth = (entry: CrawlTreeEntry, depth: number): void => {
		const list = depthEntries.get(depth) ?? [];
		list.push(entry);
		depthEntries.set(depth, list);
		for (const child of childrenOf.get(entry.key) ?? []) collectDepth(child, depth + 1);
	};
	for (const root of roots) collectDepth(root, 1);

	const ringRadius = new Map<number, number>();
	let prevRing = 0;
	const maxDepth = Math.max(0, ...depthEntries.keys());
	for (let d = 1; d <= maxDepth; d++) {
		const list = depthEntries.get(d) ?? [];
		const spacing = list.length > 0 ? Math.max(...list.map(entrySpacing)) : ITEM_SPACING_MIN;
		const minRing = Math.max(prevRing + ITEM_RING_GAP, (list.length * spacing) / (2 * Math.PI));
		ringRadius.set(d, minRing);
		prevRing = minRing;
	}

	const place = (list: CrawlTreeEntry[], parentNodeId: string, depth: number, startAngle: number, wedge: number): void => {
		if (list.length === 0) return;
		const total = list.reduce((sum, entry) => sum + (leafWeight.get(entry.key) ?? 1), 0);
		const ring = ringRadius.get(depth) ?? depth * ITEM_RING_GAP;
		let cursor = startAngle;
		for (const entry of list) {
			const w = leafWeight.get(entry.key) ?? 1;
			const slice = (wedge * w) / total;
			const angle = cursor + slice / 2;
			const x = ring * Math.cos(angle);
			const y = ring * Math.sin(angle);
			if (entry.kind === "section") {
				const section = entry.section;
				nodes.push({
					id: entry.nodeId,
					kind: "section",
					label: truncateLabel(section.title),
					fullLabel: section.title,
					title: section.title,
					x: round(x),
					y: round(y),
					r: SECTION_RADIUS,
					tone: "section",
					dashed: false,
					rating: null,
					state: null,
					section: section.id,
					address: null,
					number: null,
					path: section.path ?? null,
					parent: parentNodeId,
					links: {
						hub: section.hub_path ?? null,
						foundIn: section.found_in ?? null,
						foundAnchor: section.found_anchor ?? null,
						page: null,
						url: section.source_url ?? null,
					},
				});
				edges.push({ id: `${parentNodeId}>${entry.nodeId}`, from: parentNodeId, to: entry.nodeId });
				place(childrenOf.get(entry.key) ?? [], entry.nodeId, depth + 1, cursor, slice);
			} else {
				const item = entry.item;
				const rating = effectiveRating(item);
				const r = nodeRadius(rating);
				const displayTitle = itemDisplayTitle(item);
				nodes.push({
					id: entry.nodeId,
					kind: "item",
					label: truncateLabel(displayTitle),
					fullLabel: displayTitle,
					title: displayTitle,
					x: round(x),
					y: round(y),
					r,
					tone: itemTone(item.state, rating !== null),
					dashed: rating === null,
					rating,
					state: item.state,
					section: item.section,
					address: item.address ?? item.id,
					itemId: item.id,
					parentItemId: item.parent ?? null,
					number: item.number,
					path: item.path,
					files: itemFiles(item),
					parent: parentNodeId,
					type: nodeType(item.path, item.source_url, item.node_type),
					url: item.source_url ?? undefined,
				});
				edges.push({ id: `${parentNodeId}>${entry.nodeId}`, from: parentNodeId, to: entry.nodeId });
				addAttachments(nodes, edges, item, entry.nodeId, x, y, r, angle);
				place(childrenOf.get(entry.key) ?? [], entry.nodeId, depth + 1, cursor, slice);
			}
			cursor += slice;
		}
	};

	place(roots, courseId, 1, -Math.PI / 2, 2 * Math.PI);
	return manifestIdToNodeId;
}

/** Deterministic: the same snapshot always yields identical nodes, edges and bounds. */
export function buildGraphLayout(data: ListItemsResult, links: readonly NoteLinks[] = []): GraphLayout {
	const nodes: GraphNode[] = [];
	const edges: GraphEdge[] = [];
	const code = data.subject.code ?? "";
	const courseId = `course:${code}`;
	nodes.push({
		id: courseId,
		kind: "course",
		label: code,
		title: `${code} ${data.subject.title ?? ""}`.trim(),
		x: 0,
		y: 0,
		r: COURSE_RADIUS,
		tone: "course",
		dashed: false,
		rating: null,
		state: null,
		section: null,
		address: null,
		number: null,
		path: null,
		parent: null,
	});

	let manifestIdToNodeId = new Map<string, string>();
	if (isCrawlHierarchy(data)) {
		manifestIdToNodeId = buildCrawlItemTree(nodes, edges, data, courseId);
	} else {
		const groups = groupSections(data);
		if (groups.length > 0) {
			const weights = groups.map((g) => Math.max(1, g.items.length));
			const totalWeight = weights.reduce((a, b) => a + b, 0);
			const wedges = weights.map((w) => (2 * Math.PI * w) / totalWeight);

			const sectionRing = Math.max(SECTION_RING_MIN, (groups.length * SECTION_SPACING) / (2 * Math.PI));
			let itemRing = sectionRing + ITEM_RING_GAP;
			groups.forEach((group, index) => {
				if (group.items.length === 0) return;
				const spacing = Math.max(...group.items.map(itemSpacing));
				itemRing = Math.max(itemRing, (group.items.length * spacing) / wedges[index]);
			});

			let start = -Math.PI / 2;
			const groupIds = new Set(groups.map((g) => g.id));
			for (const group of groups) {
				for (const item of group.items) {
					if (item.id !== null) manifestIdToNodeId.set(item.id, itemNodeId(item));
				}
			}

			groups.forEach((group, index) => {
				const wedge = wedges[index];
				const centre = start + wedge / 2;
				const sectionId = `section:${group.id}`;
				const section = group.section;
				// In a shared list the sections are the server's folders. "General" is not one: it holds the files outside all folders.
				const general = data.shared !== undefined && group.title === GENERAL;
				const outside = (item: Item): boolean => general && item.path?.includes("/") !== true;
				const isFolder = !general || !group.items.every(outside);
				// A resolved page's section hangs off the section it was found in.
				const parentId = section?.parent !== undefined && section.parent !== group.id && groupIds.has(section.parent) ? `section:${section.parent}` : courseId;
				const page =
					section?.parent === undefined
						? null
						: (group.items.find((i) => i.source_url !== null && i.source_url === section.source_url && (i.path ?? "").endsWith(".md"))?.path ?? null);
				if (isFolder) nodes.push({
					id: sectionId,
					kind: "section",
					label: group.title,
					fullLabel: group.title,
					title: group.title,
					x: round(sectionRing * Math.cos(centre)),
					y: round(sectionRing * Math.sin(centre)),
					r: SECTION_RADIUS,
					tone: "section",
					dashed: false,
					rating: null,
					state: null,
					section: group.id,
					address: null,
					number: null,
					path: null,
					parent: parentId,
					links: {
						hub: section?.hub_path ?? null,
						foundIn: section?.found_in ?? null,
						foundAnchor: section?.found_anchor ?? null,
						page,
						url: section?.parent === undefined ? null : (section.source_url ?? null),
					},
				});
				if (isFolder) edges.push({ id: `${parentId}>${sectionId}`, from: parentId, to: sectionId });

				const count = group.items.length;
				group.items.forEach((item, itemIndex) => {
					const angle = start + ((itemIndex + 0.5) / count) * wedge;
					const rating = effectiveRating(item);
					const r = nodeRadius(rating);
					const nodeId = itemNodeId(item);
					const x = itemRing * Math.cos(angle);
					const y = itemRing * Math.sin(angle);
					const home = outside(item) ? courseId : sectionId;
					const itemParentNode = item.parent ? (manifestIdToNodeId.get(item.parent) ?? home) : home;
					const displayTitle = itemDisplayTitle(item);
					nodes.push({
						id: nodeId,
						kind: "item",
						label: truncateLabel(displayTitle),
						fullLabel: displayTitle,
						title: displayTitle,
						x: round(x),
						y: round(y),
						r,
						tone: itemTone(item.state, rating !== null),
						dashed: rating === null,
						rating,
						state: item.state,
						section: group.id,
						address: item.address ?? item.id,
						itemId: item.id,
						parentItemId: item.parent ?? null,
						number: item.number,
						path: item.path,
						files: itemFiles(item),
						parent: itemParentNode,
						type: nodeType(item.path, item.source_url, item.node_type),
						url: item.source_url ?? undefined,
					});
					edges.push({ id: `${itemParentNode}>${nodeId}`, from: itemParentNode, to: nodeId });
					addAttachments(nodes, edges, item, nodeId, x, y, r, angle);
				});
				start += wedge;
			});
		}
	}

	const recordedUrls = addManifestLinks(nodes, edges, data, manifestIdToNodeId, courseId);
	addExternals(nodes, edges, data, links, courseId, recordedUrls);
	return { nodes, edges, bounds: boundsOf(nodes) };
}

/** `layout` with the known page counts: a document that is not rated gets the size its pages suggest, and stays unrated. */
export function withPageEstimates(layout: GraphLayout, pagesOf: (node: GraphNode) => number | null): GraphLayout {
	let changed = false;
	const nodes = layout.nodes.map((node) => {
		const pages = node.files === undefined || node.files.length === 0 ? undefined : (pagesOf(node) ?? undefined);
		if (pages === node.pages) return node;
		changed = true;
		const estimate = node.rating === null && pages !== undefined ? ratingFromPages(pages) : undefined;
		return { ...node, pages, estimate, r: nodeRadius(node.rating ?? estimate ?? null) };
	});
	return changed ? { ...layout, nodes } : layout;
}

export interface MultiSubjectLayoutInput {
	semester: string;
	/** Address of the list: a code, or `ISS/Nextcloud`. The list itself knows only its code, which the two share. */
	subject: string;
	data: ListItemsResult;
	links?: readonly NoteLinks[];
	color?: number;
}

/** Id of a subject's group on the map; its nodes are `<group id>::<node id>`. */
export const subjectGroupId = (semester: string, subject: string): string => `subj:${semester}/${subject}`;

/**
 * Composes several subjects into one grouped graph with namespaced node/edge ids and per-node `subjectGroup` +
 * `subjectContext`. Every subject keeps its own coordinates around 0,0: `placeSubjects` finds each a spot of its own.
 */
export function buildMultiSubjectGraphLayout(subjects: readonly MultiSubjectLayoutInput[]): GraphLayout {
	const nodes: GraphNode[] = [];
	const edges: GraphEdge[] = [];
	for (const { semester, subject, data, links, color } of subjects) {
		const layout = buildGraphLayout(data, links);
		const code = data.subject.code || subject;
		const title = data.subject.title ?? "";
		const groupId = subjectGroupId(semester, subject);
		const prefix = `${groupId}::`;
		const shared = {
			subjectGroup: groupId,
			subjectGroupLabel: title && title !== code ? `${code} · ${title}` : code,
			subjectColor: color,
			subjectContext: { semester, subject, folder: data.subject.folder },
		};
		for (const node of layout.nodes) {
			nodes.push({ ...node, ...shared, id: `${prefix}${node.id}`, parent: node.parent === null ? null : `${prefix}${node.parent}` });
		}
		for (const edge of layout.edges) edges.push({ id: `${prefix}${edge.id}`, from: `${prefix}${edge.from}`, to: `${prefix}${edge.to}` });
	}
	return { nodes, edges, bounds: boundsOf(nodes) };
}

function linkTooltip(link: GraphLink): string {
	if (link.reason === "remote") return `${remotePath(link.url)} - on Nextcloud, ${formatBytes(link.size ?? 0)} (click again to download)`;
	const status =
		link.reason === "deleted"
			? "deleted link (click to scan, click again to import)"
			: link.reason === "removed"
				? "removed link (click to scan, click again to import)"
				: "out of crawl range (click to scan, click again to import)";
	return `${link.title} - ${status}: ${link.url}`;
}

/** Place every manifest `[[links]]` entry as a gray node attached to its parent (item, link, section, or course). */
function addManifestLinks(
	nodes: GraphNode[],
	edges: GraphEdge[],
	data: ListItemsResult,
	manifestIdToNodeId: ReadonlyMap<string, string>,
	courseId: string,
): Set<string> {
	const recordedUrls = new Set<string>();
	const manifestLinks = data.links ?? [];
	if (manifestLinks.length === 0) return recordedUrls;

	const byId = new Map(nodes.map((n) => [n.id, n]));
	const linkNodeIds = new Map<string, string>();
	for (const link of manifestLinks) {
		linkNodeIds.set(link.id, `link:${link.id}`);
		recordedUrls.add(link.url);
	}

	const sectionNodeIds = new Set(nodes.filter((n) => n.kind === "section").map((n) => n.section as string));
	const resolveOwner = (link: GraphLink): string => {
		// Its parent is a folder; an item may have the same id.
		if (link.reason === "remote") return link.parent === null ? courseId : `section:${link.parent}`;
		if (link.parent) {
			const itemNode = manifestIdToNodeId.get(link.parent);
			if (itemNode && byId.has(itemNode)) return itemNode;
			const linkNode = linkNodeIds.get(link.parent);
			if (linkNode && byId.has(linkNode)) return linkNode;
			if (sectionNodeIds.has(link.parent) && byId.has(`section:${link.parent}`)) return `section:${link.parent}`;
		}
		return courseId;
	};

	const pending = new Set(manifestLinks);
	// Place links whose parent is already placed first (handles chains where a removed item's children hang off its link).
	while (pending.size > 0) {
		const ready: GraphLink[] = [];
		for (const link of pending) {
			const parentLinkNode = link.parent ? linkNodeIds.get(link.parent) : undefined;
			if (parentLinkNode === undefined || byId.has(parentLinkNode)) ready.push(link);
		}
		const batch = ready.length > 0 ? ready : [...pending];
		const grouped = new Map<string, GraphLink[]>();
		for (const link of batch) {
			pending.delete(link);
			const owner = resolveOwner(link);
			const list = grouped.get(owner) ?? [];
			list.push(link);
			grouped.set(owner, list);
		}
		for (const [owner, list] of grouped) {
			const at = byId.get(owner) ?? byId.get(courseId)!;
			const outward = at.x === 0 && at.y === 0 ? null : Math.atan2(at.y, at.x);
			list.forEach((link, k) => {
				const angle = outward === null ? -Math.PI / 2 + (2 * Math.PI * k) / list.length : outward + (k - (list.length - 1) / 2) * EXTERNAL_FAN;
				const distance = at.r + EXTERNAL_DISTANCE;
				const id = linkNodeIds.get(link.id) as string;
				const displayTitle = linkDisplayTitle(link);
				const node: GraphNode = {
					id,
					kind: "external",
					label: truncateLabel(displayTitle),
					fullLabel: displayTitle,
					title: linkTooltip({ ...link, title: displayTitle }),
					x: round(at.x + distance * Math.cos(angle)),
					y: round(at.y + distance * Math.sin(angle)),
					r: EXTERNAL_RADIUS,
					tone: "gray",
					dashed: true,
					gray: true,
					rating: null,
					state: null,
					section: at.section,
					address: null,
					itemId: null,
					linkId: link.id,
					parentItemId: link.parent ?? null,
					number: null,
					path: null,
					parent: owner,
					type: nodeType(null, link.url, link.type),
					url: link.url,
					reason: link.reason,
				};
				nodes.push(node);
				byId.set(id, node);
				edges.push({ id: `${owner}>${id}`, from: owner, to: id });
			});
		}
	}
	return recordedUrls;
}

/**
 * Fallback: one gray dashed node per unfetched web link from `links` not already in `[[links]]` or imported items.
 */
function addExternals(
	nodes: GraphNode[],
	edges: GraphEdge[],
	data: ListItemsResult,
	links: readonly NoteLinks[],
	courseId: string,
	recordedUrls: ReadonlySet<string>,
): void {
	if (links.length === 0) return;
	const importedUrls = new Set<string>();
	for (const item of data.items) {
		if (item.source_url) importedUrls.add(item.source_url);
	}
	const owners = new Map<string, string>();
	for (const node of nodes) if (node.kind === "item" && node.path !== null && !owners.has(node.path)) owners.set(node.path, node.id);
	for (const section of data.sections) {
		if (section.hub_path !== undefined && !owners.has(section.hub_path)) owners.set(section.hub_path, `section:${section.id}`);
	}
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const planned = new Map<string, { owner: string; url: string; label: string }[]>();
	const seen = new Map<string, string>();
	const edgeIds = new Set(edges.map((e) => e.id));
	for (const note of links) {
		const owner = owners.get(note.path) ?? courseId;
		for (const link of note.links) {
			if (link.origin !== "web") continue;
			if (recordedUrls.has(link.url) || importedUrls.has(link.url)) continue;
			const id = `external:${link.url}`;
			if (!seen.has(id)) {
				seen.set(id, owner);
				const list = planned.get(owner) ?? [];
				list.push({ owner, url: link.url, label: link.label });
				planned.set(owner, list);
			}
			const edge = `${owner}>${id}`;
			if (!edgeIds.has(edge)) {
				edgeIds.add(edge);
				edges.push({ id: edge, from: owner, to: id });
			}
		}
	}
	for (const [owner, list] of planned) {
		const at = byId.get(owner) as GraphNode;
		const outward = at.x === 0 && at.y === 0 ? null : Math.atan2(at.y, at.x);
		list.forEach((link, k) => {
			const angle = outward === null ? (2 * Math.PI * k) / list.length : outward + (k - (list.length - 1) / 2) * EXTERNAL_FAN;
			const distance = at.r + EXTERNAL_DISTANCE;
			const type = nodeType(null, link.url);
			const displayTitle = linkDisplayTitle({ title: link.label, url: link.url, type });
			nodes.push({
				id: `external:${link.url}`,
				kind: "external",
				label: truncateLabel(displayTitle),
				fullLabel: displayTitle,
				title: `${displayTitle} - not fetched (click again to import): ${link.url}`,
				x: round(at.x + distance * Math.cos(angle)),
				y: round(at.y + distance * Math.sin(angle)),
				r: EXTERNAL_RADIUS,
				tone: "gray",
				dashed: true,
				gray: true,
				rating: null,
				state: null,
				section: at.section,
				address: null,
				itemId: null,
				linkId: null,
				parentItemId: at.itemId ?? null,
				number: null,
				path: null,
				parent: owner,
				type,
				url: link.url,
				reason: "external",
			});
		});
	}
}

/** Bounding box including each node's label, so Fit never clips text. */
export function boundsOf(nodes: readonly GraphNode[]): GraphBounds {
	if (nodes.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const node of nodes) {
		const labelled = node.kind === "section" || node.kind === "item" || node.kind === "external";
		const halfWidth = labelled ? Math.max(node.r, LABEL_HALF_WIDTH) : node.r;
		minX = Math.min(minX, node.x - halfWidth);
		maxX = Math.max(maxX, node.x + halfWidth);
		minY = Math.min(minY, node.y - node.r);
		maxY = Math.max(maxY, node.y + node.r + (labelled ? LABEL_HEIGHT : 0));
	}
	return { minX, minY, maxX, maxY };
}

/** Zero-allocation bounding box over live simulation nodes without cloning GraphNode objects. */
export function boundsOfPositioned(
	nodes: readonly { x: number; y: number; node: { r: number; kind: GraphNodeKind } }[],
	sizeMultiplier = 1,
): GraphBounds {
	if (nodes.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const entry of nodes) {
		const r = entry.node.r * sizeMultiplier;
		const kind = entry.node.kind;
		const labelled = kind === "section" || kind === "item" || kind === "external";
		const halfWidth = labelled ? Math.max(r, LABEL_HALF_WIDTH) : r;
		if (entry.x - halfWidth < minX) minX = entry.x - halfWidth;
		if (entry.x + halfWidth > maxX) maxX = entry.x + halfWidth;
		if (entry.y - r < minY) minY = entry.y - r;
		const bottom = entry.y + r + (labelled ? LABEL_HEIGHT : 0);
		if (bottom > maxY) maxY = bottom;
	}
	return { minX, minY, maxX, maxY };
}

/** Item nodes outside the filter are dimmed by the view; hubs, gray links and attachments always match. */
export function matchesFilter(node: GraphNode, filter: GraphFilter): boolean {
	if (node.kind !== "item" || filter === "all") return true;
	switch (filter) {
		case "done":
			return node.state === "done";
		case "working":
			return node.state === "working";
		case "todo":
			return node.state === "not done";
		case "unrated":
			return node.rating === null;
	}
}

// ---- viewport ----

export interface Viewport {
	scale: number;
	tx: number;
	ty: number;
}

export const MIN_SCALE = 0.08;
export const MAX_SCALE = 4;
export const ZOOM_STEP = 1.25;
/** Leaves room for the name above the topmost zone. */
const FIT_PADDING = 52;

export const clampScale = (scale: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

export function zoomPercent(viewport: Viewport): number {
	return Math.round(viewport.scale * 100);
}

/** Scale the whole graph into width x height and centre it. */
export function fitViewport(bounds: GraphBounds, width: number, height: number, padding = FIT_PADDING): Viewport {
	const w = Math.max(1, bounds.maxX - bounds.minX);
	const h = Math.max(1, bounds.maxY - bounds.minY);
	const scale = clampScale(Math.min((width - 2 * padding) / w, (height - 2 * padding) / h, 1.5));
	return {
		scale,
		tx: width / 2 - ((bounds.minX + bounds.maxX) / 2) * scale,
		ty: height / 2 - ((bounds.minY + bounds.maxY) / 2) * scale,
	};
}

/** 100% with the course hub (graph origin) at the canvas centre. */
export function actualSizeViewport(width: number, height: number): Viewport {
	return { scale: 1, tx: width / 2, ty: height / 2 };
}

/** Zoom by `factor` keeping the screen point (cx, cy) fixed. */
export function zoomAt(viewport: Viewport, factor: number, cx: number, cy: number): Viewport {
	const scale = clampScale(viewport.scale * factor);
	const ratio = scale / viewport.scale;
	return { scale, tx: cx - (cx - viewport.tx) * ratio, ty: cy - (cy - viewport.ty) * ratio };
}

export interface WorldRect {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

/**
 * Visible world-coordinate rectangle for a viewport on a `width x height` canvas,
 * expanded by `marginPx` screen pixels on every side so entering nodes/edges mount smoothly.
 */
export function viewportWorldRect(viewport: Viewport, width: number, height: number, marginPx = 80): WorldRect {
	const scale = Math.max(MIN_SCALE, viewport.scale);
	return {
		minX: (-marginPx - viewport.tx) / scale,
		minY: (-marginPx - viewport.ty) / scale,
		maxX: (width + marginPx - viewport.tx) / scale,
		maxY: (height + marginPx - viewport.ty) / scale,
	};
}

/** True when a node's body or label overlaps `rect`. */
export function isNodeInRect(
	point: { x: number; y: number },
	r: number,
	kind: GraphNodeKind,
	rect: WorldRect,
	sizeMultiplier = 1,
	labelHalfWidth = LABEL_HALF_WIDTH,
): boolean {
	const scaledR = r * sizeMultiplier;
	const labelled = kind === "section" || kind === "item" || kind === "external";
	const halfW = labelled ? Math.max(scaledR, labelHalfWidth) : scaledR;
	const bottomPad = scaledR + (labelled ? LABEL_HEIGHT : 0);
	return (
		point.x + halfW >= rect.minX &&
		point.x - halfW <= rect.maxX &&
		point.y + bottomPad >= rect.minY &&
		point.y - scaledR <= rect.maxY
	);
}

/** True when the segment from `from` to `to` intersects `rect` (AABB reject + Liang-Barsky). */
export function isEdgeInRect(
	from: { x: number; y: number },
	to: { x: number; y: number },
	rect: WorldRect,
): boolean {
	if (Math.max(from.x, to.x) < rect.minX || Math.min(from.x, to.x) > rect.maxX) return false;
	if (Math.max(from.y, to.y) < rect.minY || Math.min(from.y, to.y) > rect.maxY) return false;
	if (
		(from.x >= rect.minX && from.x <= rect.maxX && from.y >= rect.minY && from.y <= rect.maxY) ||
		(to.x >= rect.minX && to.x <= rect.maxX && to.y >= rect.minY && to.y <= rect.maxY)
	) {
		return true;
	}
	const dx = to.x - from.x;
	const dy = to.y - from.y;
	let t0 = 0;
	let t1 = 1;
	const clip = (p: number, q: number): boolean => {
		if (p === 0) return q >= 0;
		const r = q / p;
		if (p < 0) {
			if (r > t1) return false;
			if (r > t0) t0 = r;
		} else {
			if (r < t0) return false;
			if (r < t1) t1 = r;
		}
		return true;
	};
	return (
		clip(-dx, from.x - rect.minX) &&
		clip(dx, rect.maxX - from.x) &&
		clip(-dy, from.y - rect.minY) &&
		clip(dy, rect.maxY - from.y)
	);
}

/** Convert an absolute path under the vault base into a vault-relative one; otherwise unchanged. */
export function toVaultPath(absolute: string, vaultBase: string): string {
	const a = absolute.replace(/\\/g, "/");
	const base = vaultBase.replace(/\\/g, "/").replace(/\/+$/, "");
	return base && a.startsWith(`${base}/`) ? a.slice(base.length + 1) : a;
}

/** Absolute path of an item's note: subject folder + subject-relative path. */
export function notePath(subjectFolder: string, relative: string): string {
	return `${subjectFolder.replace(/[\\/]+$/, "")}/${relative.replace(/^[\\/]+/, "")}`;
}
