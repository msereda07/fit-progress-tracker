// Pure layout + viewport maths for the study graph. Must not import "obsidian".
// Input is the `list-items` snapshot (TOML-authoritative); output is a fixed,
// deterministic, source-order radial tree: course hub -> section hubs -> items -> attachments.

import type { CompletionState, Int, Item, ListItemsResult, NoteLinks, Section } from "../contract";
import { toNumber } from "../num";

export type GraphNodeKind = "course" | "section" | "item" | "attachment" | "external";
export type GraphTone = "course" | "section" | "done" | "working" | "todo" | "unrated" | "attachment" | "external";

/** What a work item, attachment or unfetched link is; drawn as its own node shape and badge. */
export type NodeType =
	| "page"
	| "pdf"
	| "web"
	| "external"
	| "doc"
	| "ppt"
	| "video"
	| "notebook"
	| "archive"
	| "code"
	| "sheet"
	| "image"
	| "audio"
	| "assignment"
	| "folder"
	| "file";

export const NODE_TYPES: readonly NodeType[] = [
	"page", "pdf", "web", "external", "doc", "ppt", "video", "notebook", "archive", "code", "sheet", "image", "audio", "assignment", "folder", "file",
];

export const NODE_TYPE_INFO: Readonly<Record<NodeType, { label: string; badge: string }>> = {
	page: { label: "Page", badge: "" },
	pdf: { label: "PDF", badge: "PDF" },
	web: { label: "Web page", badge: "WEB" },
	external: { label: "Not fetched", badge: "↗" },
	doc: { label: "Document", badge: "DOC" },
	ppt: { label: "Slides", badge: "PPT" },
	video: { label: "Video", badge: "▶" },
	notebook: { label: "Notebook", badge: "NB" },
	archive: { label: "Archive", badge: "ZIP" },
	code: { label: "Code", badge: "</>" },
	sheet: { label: "Spreadsheet", badge: "XLS" },
	image: { label: "Image", badge: "IMG" },
	audio: { label: "Audio", badge: "♪" },
	assignment: { label: "Assignment", badge: "✎" },
	folder: { label: "Folder", badge: "DIR" },
	file: { label: "Other file", badge: "FILE" },
};

export type NodeShape = "circle" | "square" | "diamond";

/** Notes are circles, downloaded files rounded squares, web pages and unfetched links diamonds. */
export function nodeShape(type: NodeType): NodeShape {
	if (type === "page" || type === "assignment" || type === "folder") return "circle";
	if (type === "web" || type === "external") return "diamond";
	return "square";
}

const EXTENSIONS: ReadonlyArray<[NodeType, readonly string[]]> = [
	["pdf", ["pdf"]],
	["doc", ["doc", "docx", "odt", "rtf", "txt", "tex"]],
	["ppt", ["ppt", "pptx", "odp", "key"]],
	["video", ["mp4", "webm", "mkv", "mov", "avi"]],
	["notebook", ["ipynb"]],
	["archive", ["zip", "tar", "gz", "tgz", "7z", "rar", "bz2", "xz"]],
	["code", ["c", "h", "cc", "cpp", "hpp", "py", "js", "ts", "java", "m", "vhd", "vhdl", "v", "rs", "go", "hs", "sh", "asm", "s"]],
	["sheet", ["xls", "xlsx", "ods", "csv"]],
	["image", ["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp"]],
	["audio", ["wav", "mp3", "ogg", "flac", "m4a", "l16"]],
];

function extensionOf(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function typeOfExtension(ext: string): NodeType | null {
	return EXTENSIONS.find(([, list]) => list.includes(ext))?.[0] ?? null;
}

/** Type a URL suggests; null for a Moodle page (course, section, mod/page). */
function urlType(input: string | null): NodeType | null {
	if (input === null) return null;
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		return null;
	}
	const host = url.hostname.toLowerCase();
	if (host === "moodle.vut.cz") {
		const mod = /^\/mod\/([a-z0-9_]+)\/view\.php$/.exec(url.pathname)?.[1];
		if (mod === "assign") return "assignment";
		if (mod === "folder") return "folder";
		if (mod === "url") return "web";
		return null;
	}
	if (/(^|\.)(youtube\.com|youtu\.be|vimeo\.com)$/.test(host)) return "video";
	if (host === "colab.research.google.com") return "notebook";
	return typeOfExtension(extensionOf(url.pathname)) ?? "web";
}

/** A work item's or attachment's type: a downloaded file by its extension, a note or fileless item by its source URL. */
export function nodeType(path: string | null, url: string | null): NodeType {
	if (path !== null) {
		const ext = extensionOf(path);
		const byExt = typeOfExtension(ext);
		if (byExt !== null) return byExt;
		if (ext !== "md") return "file";
	}
	const byUrl = urlType(url);
	if (byUrl === "assignment" || byUrl === "folder" || byUrl === "video" || byUrl === "notebook" || byUrl === "web") return byUrl;
	return path === null && byUrl !== null ? byUrl : "page";
}
export type GraphFilter = "all" | "todo" | "working" | "done" | "unrated";

export interface GraphNode {
	id: string;
	kind: GraphNodeKind;
	/** Text drawn next to the node (truncated for items). */
	label: string;
	/** Untruncated text for tooltips. */
	title: string;
	x: number;
	y: number;
	r: number;
	tone: GraphTone;
	/** Unrated items: dashed outline. */
	dashed: boolean;
	/** Effective rating 1..10, null when unrated. A hand-edited manifest can hold any integer, kept exact. */
	rating: Int | null;
	state: CompletionState | null;
	/** Section id for section/item/attachment nodes. */
	section: string | null;
	/** `--item` selector for item nodes. */
	address: string | null;
	/** Numeric path within the section (item nodes). */
	number: string | null;
	/** Subject-relative note path (item nodes) or attachment path. */
	path: string | null;
	parent: string | null;
	/** Section nodes: the notes a click opens (see `sectionTarget`). */
	links?: SectionLinks;
	/** Item, attachment and external nodes. */
	type?: NodeType;
	/** External nodes: the unfetched link. */
	url?: string;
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
 * found (at its link), else its parent section's hub, else the page. Double click: the page, or the hub.
 */
export function sectionTarget(node: GraphNode, nodes: ReadonlyMap<string, GraphNode>, double: boolean): NoteTarget | null {
	const links = node.links;
	if (node.kind !== "section" || links === undefined) return null;
	const at = (path: string | null, anchor: string | null = null): NoteTarget | null => (path === null ? null : { path, anchor, url: links.url });
	if (links.page === null) return at(links.hub);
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
export const MIN_RATING = 1;
export const MAX_RATING = 10;

const SECTION_RING_MIN = 150;
const SECTION_SPACING = 120;
const ITEM_RING_GAP = 130;
const ITEM_SPACING_MIN = 64;
const ITEM_SPACING_PAD = 28;
const ATTACHMENT_DISTANCE = 26;
const ATTACHMENT_FAN = 0.6;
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
		groups.forEach((group, index) => {
			const wedge = wedges[index];
			const centre = start + wedge / 2;
			const sectionId = `section:${group.id}`;
			const section = group.section;
			// A resolved page's section hangs off the section it was found in.
			const parentId = section?.parent !== undefined && section.parent !== group.id && groupIds.has(section.parent) ? `section:${section.parent}` : courseId;
			const page =
				section?.parent === undefined
					? null
					: (group.items.find((i) => i.source_url !== null && i.source_url === section.source_url && (i.path ?? "").endsWith(".md"))?.path ?? null);
			nodes.push({
				id: sectionId,
				kind: "section",
				label: group.title,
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
			edges.push({ id: `${parentId}>${sectionId}`, from: parentId, to: sectionId });

			const count = group.items.length;
			group.items.forEach((item, itemIndex) => {
				const angle = start + ((itemIndex + 0.5) / count) * wedge;
				const rating = effectiveRating(item);
				const r = nodeRadius(rating);
				const itemNodeId = `item:${group.id}:${item.number}`;
				const x = itemRing * Math.cos(angle);
				const y = itemRing * Math.sin(angle);
				nodes.push({
					id: itemNodeId,
					kind: "item",
					label: truncateLabel(item.title),
					title: item.title,
					x: round(x),
					y: round(y),
					r,
					tone: itemTone(item.state, rating !== null),
					dashed: rating === null,
					rating,
					state: item.state,
					section: group.id,
					address: item.address ?? item.id,
					number: item.number,
					path: item.path,
					parent: sectionId,
					type: nodeType(item.path, item.source_url),
				});
				edges.push({ id: `${sectionId}>${itemNodeId}`, from: sectionId, to: itemNodeId });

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
						section: group.id,
						address: null,
						number: null,
						path: attachment.path,
						parent: itemNodeId,
						type: nodeType(attachment.path, attachment.source_url),
					});
					edges.push({ id: `${itemNodeId}>${attachmentId}`, from: itemNodeId, to: attachmentId });
				});
			});
			start += wedge;
		});
	}

	addExternals(nodes, edges, data, links, courseId);
	return { nodes, edges, bounds: boundsOf(nodes) };
}

const EXTERNAL_RADIUS = 9;
const EXTERNAL_DISTANCE = 56;
const EXTERNAL_FAN = 0.35;

/**
 * One dashed node per unfetched web link (`links`), next to the item whose note links it, else the section whose hub
 * links it, else the course. A link several notes share is one node with an edge from each.
 */
function addExternals(nodes: GraphNode[], edges: GraphEdge[], data: ListItemsResult, links: readonly NoteLinks[], courseId: string): void {
	const owners = new Map<string, string>();
	for (const node of nodes) if (node.kind === "item" && node.path !== null && !owners.has(node.path)) owners.set(node.path, node.id);
	for (const section of data.sections) {
		if (section.hub_path !== undefined && !owners.has(section.hub_path)) owners.set(section.hub_path, `section:${section.id}`);
	}
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const planned = new Map<string, { owner: string; url: string; label: string }[]>();
	const seen = new Map<string, string>();
	const edgeIds = new Set<string>();
	for (const note of links) {
		const owner = owners.get(note.path) ?? courseId;
		for (const link of note.links) {
			if (link.origin !== "web") continue;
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
			nodes.push({
				id: `external:${link.url}`,
				kind: "external",
				label: truncateLabel(link.label),
				title: `${link.label} - not fetched: ${link.url}`,
				x: round(at.x + distance * Math.cos(angle)),
				y: round(at.y + distance * Math.sin(angle)),
				r: EXTERNAL_RADIUS,
				tone: "external",
				dashed: true,
				rating: null,
				state: null,
				section: at.section,
				address: null,
				number: null,
				path: null,
				parent: owner,
				type: type === "page" || type === "web" ? "external" : type,
				url: link.url,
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
		const labelled = node.kind === "section" || node.kind === "item";
		const halfWidth = labelled ? Math.max(node.r, LABEL_HALF_WIDTH) : node.r;
		minX = Math.min(minX, node.x - halfWidth);
		maxX = Math.max(maxX, node.x + halfWidth);
		minY = Math.min(minY, node.y - node.r);
		maxY = Math.max(maxY, node.y + node.r + (labelled ? LABEL_HEIGHT : 0));
	}
	return { minX, minY, maxX, maxY };
}

/** Item nodes outside the filter are dimmed by the view; hubs and attachments always match. */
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

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 3;
export const ZOOM_STEP = 1.25;
const FIT_PADDING = 32;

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
