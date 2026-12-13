import {
	DropdownComponent,
	FileSystemAdapter,
	ItemView,
	Menu,
	Notice,
	Plugin,
	Setting,
	TFile,
	ViewStateResult,
	WorkspaceLeaf,
	setIcon,
} from "obsidian";
import type { App } from "obsidian";
import { Backend, BackendError } from "../backend";
import type { ListItemsResult, NoteLinks, ScanNodeResult } from "../contract";
import {
	DISPLAY_SLIDERS,
	FORCE_SLIDERS,
	GRAPH_SLIDERS,
	OBSIDIAN_GRAPH_DEFAULTS,
	WARMUP_TICKS,
	activeSimulationSubset,
	applyDragPropagation,
	applyFreezeLocks,
	clampReleaseVelocity,
	clearFreezeLocks,
	createSimulation,
	dragPropagationWeights,
	edgeSegment,
	labelOpacity,
	neighbourMap,
	oneHopFreeSet,
	rebindSimulation,
	seedNodes,
} from "./graph-forces";
import type { GraphConfig, GraphSimulation, GraphSliderKey, Point, SimLink, SimNode } from "./graph-forces";
import { type FolderTarget, nodesForFolder } from "./graph-folder";
import {
	GROUP_PALETTE_SIZE,
	type GraphGroup,
	centerGroupViewport,
	computeGroupZones,
	detectGraphGroups,
	isZoneInRect,
} from "./graph-groups";
import {
	EXTERNAL_RADIUS,
	GraphEdge,
	GraphFilter,
	GraphLayout,
	GraphNode,
	NODE_TYPE_INFO,
	NODE_TYPE_SVG,
	type NodeType,
	SECTION_RADIUS,
	nodeShape,
	nodeType,
	type NoteTarget,
	sectionTarget,
	targetLine,
	truncateLabel,
	Viewport,
	ZOOM_STEP,
	actualSizeViewport,
	boundsOf,
	buildGraphLayout,
	buildMultiSubjectGraphLayout,
	fitViewport,
	isEdgeInRect,
	isNodeInRect,
	matchesFilter,
	notePath,
	toVaultPath,
	viewportWorldRect,
	zoomAt,
	zoomPercent,
} from "./graph-layout";
import type { Selection } from "./inspector-model";

export const VIEW_TYPE_GRAPH = "fit-tracker-graph";

const SVG_NS = "http://www.w3.org/2000/svg";
const ALL_SUBJECTS_VALUE = "__all__";
const SELECTION_RING_GAP = 8;
const SECTION_CORNER = 9;
const LABEL_OFFSET = 16;
const ARROW_SIZE = 8;
const DRAG_THRESHOLD = 4;
const DRAG_ALPHA_TARGET = 0.3;
const FROZEN_DRAG_ALPHA_TARGET = 0.22;
const FROZEN_RELEASE_ALPHA = 0.18;
const FROZEN_VELOCITY_DECAY = 0.48;
const DEFAULT_VELOCITY_DECAY = 0.4;
const FREEZE_INERTIA_MS = 650;
const REHEAT_ALPHA = 0.3;
const SETTLE_ALPHA = 0.1;
const GROWTH_ALPHA = 0.28;
const WHEEL_ZOOM_SPEED = 0.0014;
const WHEEL_DELTA_CLAMP = 120;
const SAVE_DELAY_MS = 400;
const VIEWPORT_DOM_MARGIN_PX = 80;
const VIEWPORT_SIM_MARGIN_PX = 120;
const SIM_REBIND_DELAY_MS = 120;
const ZOOM_ANIM_MS = 220;
const SPAWN_ANIM_MS = 420;
const SECTION_ZOOM_PADDING = 48;
const PREVIEW_SECTION_MIN_LINKS = 2;
const PREVIEW_DISTANCE = 68;
const PREVIEW_FAN = 0.44;
const LARGE_GRAPH_WARMUP_THRESHOLD = 180;
const LARGE_GRAPH_WARMUP_TICKS = 30;

let svgIdCounter = 0;

export interface GraphContext {
	semester: string;
	subject: string;
	/** Optional subject-relative subfolder/section to zoom to upon load. */
	folder?: string;
}

/** Payload for the inspector: either an imported item or a gray/unfetched link node. */
export type GraphSelection = Selection;

export interface GraphConfigStore {
	load(): Promise<GraphConfig>;
	save(config: GraphConfig): Promise<void>;
	/** Drop the plugin's own changes and return the vault's Obsidian graph settings. */
	reset(): Promise<GraphConfig>;
}

export interface GraphDeps {
	backend(): Backend;
	/** Subject to show when the view carries no state of its own (e.g. the selected left-menu folder). */
	context(): GraphContext | null | Promise<GraphContext | null>;
	/** Called on a single click of an item or gray link node. */
	onSelect(selection: GraphSelection): void;
	onSubjectChange?(): void;
	/** Open a note given its absolute path. Defaults to opening the matching vault file. */
	openNote?(absolutePath: string): void | Promise<void>;
	/** Display + forces settings; without it the view starts from Obsidian's defaults and keeps changes in memory. */
	graphConfig?: GraphConfigStore;
	/** Legacy fallback: imports unfetched links of the subject. */
	importLinks?(context: GraphContext, urls: string[]): Promise<void>;
	/** Read-only depth-1 preview scan of a clicked node URL, returning discovered sections/children with `is_new` flags. */
	scanNode?(context: GraphContext, url: string): Promise<ScanNodeResult>;
	/** Imports a gray/out-of-range node on second click (or context menu) and updates its children. */
	importNode?(context: GraphContext, target: { url: string; parentId: string | null; linkId: string | null }): Promise<void>;
	/** Deletes an imported node in the graph, leaving a gray `link` node and removing its children. */
	deleteNode?(context: GraphContext, itemId: string): Promise<void>;
	/** Opens a web link. Default: window.open. */
	openUrl?(url: string): void;
}

const FILTER_LABELS: Record<GraphFilter, string> = {
	all: "All work",
	todo: "To study",
	working: "Working",
	done: "Done",
	unrated: "Unrated",
};

const LEGEND: ReadonlyArray<{ cls: string; text: string }> = [
	{ cls: "is-todo", text: "To study" },
	{ cls: "is-working", text: "Working" },
	{ cls: "is-done", text: "Done" },
	{ cls: "is-unrated", text: "Unrated" },
	{ cls: "is-gray", text: "Unfetched / Link" },
	{ cls: "is-new", text: "New file" },
	{ cls: "is-section", text: "Section" },
];

function svgEl<K extends keyof SVGElementTagNameMap>(
	parent: Element,
	tag: K,
	attrs: Record<string, string | number> = {},
	cls?: string,
): SVGElementTagNameMap[K] {
	const el = document.createElementNS(SVG_NS, tag);
	for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
	if (cls) el.setAttribute("class", cls);
	parent.appendChild(el);
	return el;
}

const coord = (n: number): string => n.toFixed(1);

interface MultiSubjectScope {
	label: string;
	semester: string;
	subjects: Array<{ semester: string; subject: string }>;
}

/** Main-pane study map: a viewport-culled force-directed graph scoped to the selected folder with subject grouping & freeze mode. */
export class GraphView extends ItemView {
	private readonly deps: GraphDeps;
	private subjectRef: GraphContext | null = null;
	private multiScope: MultiSubjectScope | null = null;
	private activeScopeKey = "";
	private data: ListItemsResult | null = null;
	/** Unfetched links of the subject's notes, drawn as fallback gray nodes. */
	private noteLinks: NoteLinks[] = [];
	private baseLayout: GraphLayout | null = null;
	private layout: GraphLayout | null = null;
	private active: GraphContext | null = null;
	private filter: GraphFilter = "all";
	private config: GraphConfig = { ...OBSIDIAN_GRAPH_DEFAULTS };
	private selectedId: string | null = null;
	private importingIds = new Set<string>();
	private scanningIds = new Set<string>();
	private scannedUrls = new Map<string, { anchorNodeId: string; result: ScanNodeResult }>();
	private newNodeIds = new Set<string>();
	private spawningIds = new Set<string>();
	private knownManifestNodeIds = new Set<string>();
	private spawnClearTimer: number | null = null;
	private viewport: Viewport = { scale: 1, tx: 0, ty: 0 };
	private fitPending = true;
	private focusedFolder: string | null = null;
	private pendingZoomFolder: string | null = null;
	private loading = 0;

	private frozen = false;
	private freezeInertiaTimer: number | null = null;
	private activeFreeIds: Set<string> | null = null;

	private groups: GraphGroup[] = [];
	private nodeGroup = new Map<string, string>();
	private nodeRadii = new Map<string, number>();
	private zoneEls = new Map<string, { group: SVGGElement; path: SVGPathElement; label: SVGTextElement }>();

	private simulation: GraphSimulation | null = null;
	private simNodes: SimNode[] = [];
	private simNodeById = new Map<string, SimNode>();
	private allEdges: GraphEdge[] = [];
	private edgeById = new Map<string, GraphEdge>();
	private activeSimNodeIds = new Set<string>();
	private neighbours = new Map<string, Set<string>>();
	/** Live simulation nodes by id; their x/y survive a redraw of the same subject. */
	private positions = new Map<string, Point>();
	private nodeEls = new Map<string, SVGGElement>();
	private edgeEls = new Map<string, SVGLineElement>();
	private hoverId: string | null = null;
	private drag: {
		id: string;
		x: number;
		y: number;
		offsetX: number;
		offsetY: number;
		lastWorld: Point;
		lastMoveAt: number;
		vx: number;
		vy: number;
		moved: boolean;
		weights: Map<string, number> | null;
	} | null = null;
	private suppressClick = false;
	private saveTimer: number | null = null;
	private simRebindTimer: number | null = null;
	private zoomAnimFrame: number | null = null;
	private readonly svgInstanceId = ++svgIdCounter;
	private readonly arrowId = `fit-graph-arrow-${this.svgInstanceId}`;
	private readonly zoneGradPrefix = `fit-graph-zone-grad-${this.svgInstanceId}`;

	private subtitleEl!: HTMLElement;
	private typesEl!: HTMLElement;
	private statusEl!: HTMLElement;
	private subjectDropdown!: DropdownComponent;
	private freezeButtonEl!: HTMLButtonElement;
	private canvasEl!: HTMLElement;
	private settingsEl: HTMLElement | null = null;
	private helpEl: HTMLElement | null = null;
	private subjectsEl: HTMLElement | null = null;
	/** Other subjects of the semester (for single-subject view), loaded lazily when the Subjects popover opens. */
	private semesterSubjects: Array<{ code: string; title: string }> | null = null;
	private svgEl: SVGSVGElement | null = null;
	private worldEl: SVGGElement | null = null;
	private zonesLayerEl: SVGGElement | null = null;
	private edgesLayerEl: SVGGElement | null = null;
	private nodesLayerEl: SVGGElement | null = null;
	private zoomLabelEl!: HTMLElement;
	private overlayEl!: HTMLElement;
	private resizeObserver: ResizeObserver | null = null;

	constructor(leaf: WorkspaceLeaf, deps: GraphDeps) {
		super(leaf);
		this.deps = deps;
	}

	getViewType(): string {
		return VIEW_TYPE_GRAPH;
	}

	getDisplayText(): string {
		return "Study graph";
	}

	getIcon(): string {
		return "network";
	}

	getState(): Record<string, unknown> {
		return { ...(this.subjectRef ?? {}) };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const next = state as Partial<GraphContext> | null;
		if (next?.semester && next.subject) {
			this.multiScope = null;
			this.subjectRef = { semester: next.semester, subject: next.subject };
			this.focusedFolder = next.folder ?? null;
			this.pendingZoomFolder = next.folder ?? null;
			this.fitPending = !next.folder;
		}
		await super.setState(state, result);
		if (this.canvasEl) await this.refresh();
	}

	async onOpen(): Promise<void> {
		this.config = { ...OBSIDIAN_GRAPH_DEFAULTS, ...((await this.deps.graphConfig?.load()) ?? {}) };
		this.buildShell();
		await this.refresh();
	}

	async onClose(): Promise<void> {
		this.cancelZoomAnimation();
		this.cancelSimRebind();
		this.clearSpawnTimer();
		this.clearFreezeInertiaTimer();
		this.stopSimulation();
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
			await this.saveConfig();
		}
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.contentEl.empty();
	}

	private clearFreezeInertiaTimer(): void {
		if (this.freezeInertiaTimer !== null) {
			window.clearTimeout(this.freezeInertiaTimer);
			this.freezeInertiaTimer = null;
		}
	}

	private clearScanState(): void {
		this.scannedUrls.clear();
		this.scanningIds.clear();
		this.newNodeIds.clear();
		this.spawningIds.clear();
		this.knownManifestNodeIds.clear();
		this.clearSpawnTimer();
	}

	private clearSpawnTimer(): void {
		if (this.spawnClearTimer !== null) {
			window.clearTimeout(this.spawnClearTimer);
			this.spawnClearTimer = null;
		}
	}

	private markSpawning(ids: Iterable<string>): void {
		let added = false;
		for (const id of ids) {
			this.spawningIds.add(id);
			added = true;
		}
		if (!added) return;
		this.clearSpawnTimer();
		this.spawnClearTimer = window.setTimeout(() => {
			this.spawnClearTimer = null;
			this.spawningIds.clear();
			for (const el of this.nodeEls.values()) el.removeClass("is-spawning");
		}, SPAWN_ANIM_MS);
	}

	/** Resolve the owning `{ semester, subject }` for a node (works in both single- and multi-subject graphs). */
	private contextForNode(node: GraphNode): GraphContext | null {
		if (node.subjectContext) {
			return { semester: node.subjectContext.semester, subject: node.subjectContext.subject };
		}
		return this.active;
	}

	/** Resolve the owning subject's absolute folder path on disk for opening notes/sections. */
	private folderForNode(node: GraphNode): string | null {
		return node.subjectContext?.folder ?? this.data?.subject.folder ?? null;
	}

	/** Show a specific subject; the next load fits the graph (or zooms to `context.folder`) into the canvas. */
	async setSubject(context: GraphContext): Promise<void> {
		this.cancelZoomAnimation();
		this.multiScope = null;
		this.subjectRef = { semester: context.semester, subject: context.subject };
		this.focusedFolder = context.folder ?? null;
		this.pendingZoomFolder = context.folder ?? null;
		this.fitPending = !context.folder;
		this.selectedId = null;
		this.positions.clear();
		this.clearScanState();
		await this.refresh();
		this.app.workspace.requestSaveLayout();
	}

	/** Show multiple subjects together as color-coded gradient blobs with strong inter-subject repulsion. */
	async setMultiSubjects(scope: MultiSubjectScope): Promise<void> {
		this.cancelZoomAnimation();
		this.multiScope = scope;
		this.subjectRef = null;
		this.focusedFolder = null;
		this.pendingZoomFolder = null;
		this.fitPending = true;
		this.selectedId = null;
		this.positions.clear();
		this.clearScanState();
		await this.refresh();
	}

	/**
	 * Scope the graph to a left-menu folder selection:
	 * - Subject folder -> displays only that subject and fits it.
	 * - Subfolder / section inside a subject -> displays that subject and smoothly zooms to that section.
	 * - Ancestor folder (e.g. semester / vault root) -> displays all tracked subjects inside that folder as grouped blobs.
	 * - Untracked folder -> clears the graph and explains that the folder has no tracked subject.
	 */
	async focusFolder(target: FolderTarget): Promise<void> {
		if (!this.canvasEl) return;
		this.cancelZoomAnimation();

		if (target.kind === "outside") {
			this.loading++;
			this.subjectRef = null;
			this.multiScope = null;
			this.active = null;
			this.activeScopeKey = "";
			this.data = null;
			this.baseLayout = null;
			this.layout = null;
			this.focusedFolder = null;
			this.pendingZoomFolder = null;
			this.clearScanState();
			this.subtitleEl.setText(target.folderPath || "Vault");
			this.typesEl.empty();
			this.renderStatus();
			const label = target.folderPath ? `"${target.folderPath}"` : "the vault root";
			this.showMessage(`No tracked subject in ${label}. Select a subject folder in the left menu.`);
			return;
		}

		if (target.kind === "ancestor") {
			if (target.subjects.length === 1) {
				const only = target.subjects[0]!;
				await this.setSubject({ semester: only.semester, subject: only.subject });
				return;
			}
			const semester = target.subjects[0]?.semester ?? "";
			await this.setMultiSubjects({
				label: target.folderPath || "All subjects",
				semester,
				subjects: target.subjects.map((s) => ({ semester: s.semester, subject: s.subject })),
			});
			return;
		}

		const sameSubject =
			this.multiScope === null &&
			this.active !== null &&
			this.active.semester === target.semester &&
			this.active.subject === target.subject &&
			this.layout !== null &&
			this.data !== null;

		if (target.kind === "subject") {
			this.focusedFolder = null;
			this.pendingZoomFolder = null;
			if (sameSubject) {
				this.updateSubtitle();
				this.fit(true);
				return;
			}
			await this.setSubject({ semester: target.semester, subject: target.subject });
			return;
		}

		// target.kind === "section"
		this.focusedFolder = target.relativeFolder;
		if (sameSubject) {
			this.updateSubtitle();
			this.zoomToFolder(target.relativeFolder, true);
			return;
		}
		await this.setSubject({
			semester: target.semester,
			subject: target.subject,
			folder: target.relativeFolder,
		});
	}

	/** Highlight an item selected elsewhere (e.g. in the inspector) without calling onSelect. */
	selectAddress(section: string, address: string): void {
		const node = this.layout?.nodes.find((n) => n.kind === "item" && n.section === section && n.address === address);
		this.selectedId = node?.id ?? null;
		this.updateClasses();
	}

	private updateSubtitle(): void {
		if (this.multiScope) {
			const count = this.multiScope.subjects.length;
			this.subtitleEl.setText(`${this.multiScope.label} · ${count} ${count === 1 ? "subject" : "subjects"}`);
			return;
		}
		if (!this.data) return;
		const base = `${this.data.subject.code} · ${this.data.subject.title}`;
		this.subtitleEl.setText(this.focusedFolder ? `${base} — ${this.focusedFolder}` : base);
	}

	/** Merge transient depth-1 scan previews on top of the manifest layout without duplicating existing nodes. */
	private buildEffectiveLayout(base: GraphLayout): GraphLayout {
		if (this.scannedUrls.size === 0) return base;
		const nodes: GraphNode[] = [...base.nodes];
		const edges: GraphEdge[] = [...base.edges];
		const byId = new Map<string, GraphNode>(nodes.map((n) => [n.id, n]));
		const existingUrls = new Set<string>();
		for (const n of nodes) {
			if (n.url) existingUrls.add(n.url);
		}
		const edgeIds = new Set<string>(edges.map((e) => e.id));

		for (const [scannedUrl, { anchorNodeId, result }] of this.scannedUrls) {
			const anchor = byId.get(anchorNodeId) ?? nodes.find((n) => n.url === scannedUrl);
			if (!anchor) continue;
			const anchorPos = this.positions.get(anchor.id) ?? { x: anchor.x, y: anchor.y };
			const outward = anchorPos.x === 0 && anchorPos.y === 0 ? -Math.PI / 2 : Math.atan2(anchorPos.y, anchorPos.x);

			// Filter to children not already present in the graph.
			const freshChildren = result.children.filter((c) => !existingUrls.has(c.url));
			if (freshChildren.length === 0) continue;

			// Count links per HTML section to preview multi-link section hubs (>= 2 links).
			const sectionCounts = new Map<string, number>();
			for (const child of freshChildren) {
				if (child.section_anchor) {
					sectionCounts.set(child.section_anchor, (sectionCounts.get(child.section_anchor) ?? 0) + 1);
				}
			}

			const previewSections = new Map<string, GraphNode>();
			const sectionEntries = [...sectionCounts.entries()].filter(([, count]) => count >= PREVIEW_SECTION_MIN_LINKS);
			const directChildren = freshChildren.filter(
				(c) => !c.section_anchor || (sectionCounts.get(c.section_anchor) ?? 0) < PREVIEW_SECTION_MIN_LINKS,
			);
			const topCount = sectionEntries.length + directChildren.length;
			let topSlot = 0;

			for (const [secAnchor] of sectionEntries) {
				const secTitle =
					result.sections.find((s) => s.anchor === secAnchor)?.title ??
					freshChildren.find((c) => c.section_anchor === secAnchor)?.section_title ??
					secAnchor;
				const secNodeId = `preview-sec:${anchor.id}:${secAnchor}`;
				const angle = outward + (topSlot - (topCount - 1) / 2) * PREVIEW_FAN;
				topSlot++;
				const dist = anchor.r + PREVIEW_DISTANCE;
				const secNode: GraphNode = {
					id: secNodeId,
					kind: "section",
					label: truncateLabel(secTitle),
					title: `${secTitle} (section preview — click parent again to import)`,
					x: anchorPos.x + dist * Math.cos(angle),
					y: anchorPos.y + dist * Math.sin(angle),
					r: SECTION_RADIUS * 0.85,
					tone: "section",
					dashed: true,
					gray: true,
					preview: true,
					isNew: true,
					rating: null,
					state: null,
					section: anchor.section,
					address: null,
					number: null,
					path: null,
					parent: anchor.id,
					subjectGroup: anchor.subjectGroup,
					subjectGroupLabel: anchor.subjectGroupLabel,
					subjectContext: anchor.subjectContext,
				};
				if (!byId.has(secNodeId)) {
					nodes.push(secNode);
					byId.set(secNodeId, secNode);
					const eid = `${anchor.id}>${secNodeId}`;
					if (!edgeIds.has(eid)) {
						edgeIds.add(eid);
						edges.push({ id: eid, from: anchor.id, to: secNodeId });
					}
				}
				previewSections.set(secAnchor, byId.get(secNodeId)!);
			}

			const groupedByOwner = new Map<string, typeof freshChildren>();
			for (const child of freshChildren) {
				const secNode = child.section_anchor ? previewSections.get(child.section_anchor) : undefined;
				const ownerId = secNode ? secNode.id : anchor.id;
				const list = groupedByOwner.get(ownerId) ?? [];
				list.push(child);
				groupedByOwner.set(ownerId, list);
			}

			for (const [ownerId, children] of groupedByOwner) {
				const owner = byId.get(ownerId) ?? anchor;
				const ownerPos = this.positions.get(owner.id) ?? { x: owner.x, y: owner.y };
				const ownerOutward = ownerPos.x === 0 && ownerPos.y === 0 ? outward : Math.atan2(ownerPos.y, ownerPos.x);
				children.forEach((child, idx) => {
					if (existingUrls.has(child.url)) return;
					existingUrls.add(child.url);
					const slot = ownerId === anchor.id ? topSlot++ : idx;
					const total = ownerId === anchor.id ? topCount : children.length;
					const angle = ownerOutward + (slot - (total - 1) / 2) * PREVIEW_FAN;
					const dist = owner.r + PREVIEW_DISTANCE;
					const childId = `preview:${owner.id}:${child.url}`;
					const childNode: GraphNode = {
						id: childId,
						kind: "external",
						label: truncateLabel(child.title),
						title: `${child.title} — ${child.is_new ? "new file" : "discovered"} (click to scan, click again to import): ${child.url}`,
						x: ownerPos.x + dist * Math.cos(angle),
						y: ownerPos.y + dist * Math.sin(angle),
						r: EXTERNAL_RADIUS,
						tone: "gray",
						dashed: true,
						gray: true,
						preview: true,
						isNew: child.is_new,
						rating: null,
						state: null,
						section: owner.section,
						address: null,
						itemId: null,
						linkId: null,
						parentItemId: anchor.itemId ?? anchor.linkId ?? anchor.parentItemId ?? null,
						number: null,
						path: null,
						parent: owner.id,
						type: nodeType(null, child.url, child.type),
						url: child.url,
						reason: "depth",
						subjectGroup: owner.subjectGroup,
						subjectGroupLabel: owner.subjectGroupLabel,
						subjectContext: owner.subjectContext,
					};
					nodes.push(childNode);
					byId.set(childId, childNode);
					const eid = `${owner.id}>${childId}`;
					if (!edgeIds.has(eid)) {
						edgeIds.add(eid);
						edges.push({ id: eid, from: owner.id, to: childId });
					}
				});
			}
		}

		return { nodes, edges, bounds: boundsOf(nodes) };
	}

	/** Re-read the TOML-backed snapshot(s) and redraw, keeping zoom, filter, selection and node positions. */
	async refresh(): Promise<void> {
		if (!this.canvasEl) return;
		const token = ++this.loading;
		try {
			const backend = this.deps.backend();

			if (this.multiScope) {
				const scope = this.multiScope;
				const scopeKey = `multi:${scope.subjects.map((s) => `${s.semester}/${s.subject}`).join(",")}`;
				const semesterSubjects = scope.semester ? await backend.listSubjects(scope.semester).catch(() => []) : [];
				const loaded = await Promise.all(
					scope.subjects.map(async (entry) => {
						const [data, links] = await Promise.all([
							backend.listItems(entry.semester, entry.subject),
							Promise.resolve()
								.then(() => backend.links(entry.semester, entry.subject))
								.catch(() => null),
						]);
						return { semester: entry.semester, data, links: links?.notes ?? [] };
					}),
				);
				if (token !== this.loading) return;
				const scopeChanged = this.activeScopeKey !== scopeKey;
				if (scopeChanged) {
					this.fitPending = true;
					this.selectedId = null;
					this.positions.clear();
					this.clearScanState();
					this.deps.onSubjectChange?.();
				}
				this.activeScopeKey = scopeKey;
				this.active = scope.semester ? { semester: scope.semester, subject: ALL_SUBJECTS_VALUE } : null;
				this.data = null;
				this.noteLinks = [];

				this.subjectDropdown.selectEl.empty();
				this.subjectDropdown.addOption(ALL_SUBJECTS_VALUE, `All subjects (${scope.subjects.length})`);
				for (const subj of semesterSubjects) {
					this.subjectDropdown.addOption(subj.code, `${subj.code} - ${subj.title}`);
				}
				this.subjectDropdown.setValue(ALL_SUBJECTS_VALUE).setDisabled(semesterSubjects.length === 0);

				this.baseLayout = buildMultiSubjectGraphLayout(loaded);
				const newlyAdded: string[] = [];
				if (!scopeChanged && this.knownManifestNodeIds.size > 0) {
					for (const node of this.baseLayout.nodes) {
						if (!this.knownManifestNodeIds.has(node.id)) {
							newlyAdded.push(node.id);
							if (node.kind === "item" || node.kind === "external") this.newNodeIds.add(node.id);
						}
					}
				}
				this.knownManifestNodeIds = new Set(this.baseLayout.nodes.map((n) => n.id));
				this.layout = this.buildEffectiveLayout(this.baseLayout);
				if (newlyAdded.length > 0) this.markSpawning(newlyAdded);

				this.renderTypeLegend();
				this.renderStatus();
				if (this.selectedId && !this.layout.nodes.some((n) => n.id === this.selectedId)) this.selectedId = null;
				this.updateSubtitle();
				this.renderGraph(newlyAdded.length > 0 ? GROWTH_ALPHA : SETTLE_ALPHA, newlyAdded.length > 0 ? new Set(newlyAdded) : undefined);
				return;
			}

			const context = this.subjectRef ?? (await this.deps.context());
			if (token !== this.loading) return;
			if (!context) {
				this.showMessage("Select a subject folder in the left menu to see its study map.");
				return;
			}
			if (context.folder && this.pendingZoomFolder === null && this.focusedFolder === null) {
				this.focusedFolder = context.folder;
				this.pendingZoomFolder = context.folder;
				this.fitPending = false;
			}
			const [subjects, data, links] = await Promise.all([
				backend.listSubjects(context.semester),
				backend.listItems(context.semester, context.subject),
				// External nodes are extra: a failing `links` leaves the graph without them.
				Promise.resolve()
					.then(() => backend.links(context.semester, context.subject))
					.catch(() => null),
			]);
			if (token !== this.loading) return;
			const scopeKey = `single:${context.semester}/${context.subject}`;
			const subjectChanged = this.activeScopeKey !== scopeKey;
			if (subjectChanged) {
				this.fitPending = this.pendingZoomFolder === null;
				this.selectedId = null;
				this.positions.clear();
				this.clearScanState();
				this.deps.onSubjectChange?.();
			}
			this.activeScopeKey = scopeKey;
			this.active = { semester: context.semester, subject: context.subject };
			this.subjectDropdown.selectEl.empty();
			if (subjects.length >= 2) {
				this.subjectDropdown.addOption(ALL_SUBJECTS_VALUE, `All subjects (${subjects.length})`);
			}
			for (const subject of subjects) {
				this.subjectDropdown.addOption(subject.code, `${subject.code} - ${subject.title}`);
			}
			this.subjectDropdown.setValue(context.subject).setDisabled(subjects.length === 0);
			this.data = data;
			this.noteLinks = links?.notes ?? [];
			this.baseLayout = buildGraphLayout(data, this.noteLinks);

			// Detect newly added manifest nodes on the same subject so they grow smoothly from their parent and get marked new.
			const newlyAdded: string[] = [];
			if (!subjectChanged && this.knownManifestNodeIds.size > 0) {
				for (const node of this.baseLayout.nodes) {
					if (!this.knownManifestNodeIds.has(node.id)) {
						newlyAdded.push(node.id);
						if (node.kind === "item" || node.kind === "external") this.newNodeIds.add(node.id);
					}
				}
			}
			this.knownManifestNodeIds = new Set(this.baseLayout.nodes.map((n) => n.id));
			this.layout = this.buildEffectiveLayout(this.baseLayout);
			if (newlyAdded.length > 0) this.markSpawning(newlyAdded);

			this.renderTypeLegend();
			this.renderStatus();
			if (this.selectedId && !this.layout.nodes.some((n) => n.id === this.selectedId)) this.selectedId = null;
			this.updateSubtitle();
			this.renderGraph(newlyAdded.length > 0 ? GROWTH_ALPHA : SETTLE_ALPHA, newlyAdded.length > 0 ? new Set(newlyAdded) : undefined);
		} catch (error) {
			if (token !== this.loading) return;
			this.showError(error);
		}
	}

	private buildShell(): void {
		const root = this.contentEl;
		root.empty();
		root.addClass("fit-graph");
		root.style.setProperty("--fit-graph-line-size", String(this.config.lineSizeMultiplier));

		const header = root.createDiv({ cls: "fit-graph-header" });
		const heading = header.createDiv({ cls: "fit-graph-heading" });
		this.subtitleEl = heading.createDiv({ cls: "fit-graph-subtitle", text: "Study map" });
		const selectors = header.createDiv({ cls: "fit-graph-selectors" });
		const subjectHost = selectors.createDiv({ cls: "fit-graph-subject" });
		this.subjectDropdown = new DropdownComponent(subjectHost).setDisabled(true).onChange((subject) => {
			const semester = this.multiScope?.semester || this.active?.semester;
			if (!semester) return;
			if (subject === ALL_SUBJECTS_VALUE) {
				void this.deps
					.backend()
					.listSubjects(semester)
					.then((list) => {
						if (list.length === 0) return;
						return this.setMultiSubjects({
							label: semester,
							semester,
							subjects: list.map((s) => ({ semester, subject: s.code })),
						});
					});
				return;
			}
			return this.setSubject({ semester, subject });
		});
		this.subjectDropdown.selectEl.setAttr("aria-label", "Study graph subject");
		const filterHost = selectors.createDiv({ cls: "fit-graph-filter" });
		new DropdownComponent(filterHost)
			.addOptions(FILTER_LABELS)
			.setValue(this.filter)
			.onChange((value) => {
				this.filter = value as GraphFilter;
				this.updateClasses();
			});

		this.canvasEl = root.createDiv({ cls: "fit-graph-canvas" });
		this.overlayEl = this.canvasEl.createDiv({ cls: "fit-graph-overlay" });
		const toolbar = this.canvasEl.createDiv({ cls: "fit-graph-toolbar" });
		const subjectsButton = toolbar.createEl("button", {
			cls: "fit-graph-subjects-button",
			attr: { type: "button", "aria-label": "Subjects — center a subject on screen", "aria-haspopup": "true" },
		});
		setIcon(subjectsButton.createSpan({ cls: "fit-graph-subjects-button-icon" }), "layers");
		subjectsButton.createSpan({ text: "Subjects" });
		setIcon(subjectsButton.createSpan({ cls: "fit-graph-subjects-button-icon" }), "chevron-down");
		subjectsButton.addEventListener("click", () => this.toggleSubjects());
		this.freezeButtonEl = toolbar.createEl("button", {
			cls: "fit-graph-tool-button clickable-icon",
			attr: {
				"aria-label": "Freeze layout (only dragged node + 1st-level children move with brief inertia)",
				"aria-pressed": "false",
				title: "Freeze layout",
			},
		});
		setIcon(this.freezeButtonEl, "snowflake");
		this.freezeButtonEl.addEventListener("click", () => this.toggleFreeze());
		const helpButton = toolbar.createEl("button", {
			cls: "fit-graph-tool-button clickable-icon",
			attr: { "aria-label": "Legend & controls" },
		});
		setIcon(helpButton, "help-circle");
		helpButton.addEventListener("click", () => this.toggleHelp());
		const settingsButton = toolbar.createEl("button", {
			cls: "fit-graph-tool-button clickable-icon",
			attr: { "aria-label": "Graph settings" },
		});
		setIcon(settingsButton, "settings");
		settingsButton.addEventListener("click", () => this.toggleSettings());

		const footer = root.createDiv({ cls: "fit-graph-footer" });
		const footerLeft = footer.createDiv({ cls: "fit-graph-footer-left" });
		this.typesEl = footerLeft.createDiv({ cls: "fit-graph-types" });
		this.statusEl = footerLeft.createDiv({ cls: "fit-graph-status" });
		const zoom = footer.createDiv({ cls: "fit-graph-zoom" });
		this.zoomButton(zoom, "−", "Zoom out", () => this.zoomBy(1 / ZOOM_STEP));
		this.zoomLabelEl = this.zoomButton(zoom, "100%", "Actual size", () => {
			this.cancelZoomAnimation();
			const { width, height } = this.canvasSize();
			this.setViewport(actualSizeViewport(width, height));
		});
		this.zoomButton(zoom, "+", "Zoom in", () => this.zoomBy(ZOOM_STEP));
		this.zoomButton(zoom, "Fit", "Fit graph to view", () => this.fit());

		this.resizeObserver = new ResizeObserver(() => {
			if (!this.layout) return;
			const { width, height } = this.canvasSize();
			if (width === 0 || height === 0) return;
			if (this.pendingZoomFolder !== null) {
				const folder = this.pendingZoomFolder;
				this.pendingZoomFolder = null;
				this.zoomToFolder(folder, false);
			} else if (this.fitPending) {
				this.fit(false);
			} else {
				this.syncViewportCulling();
				this.scheduleSimRebind();
			}
		});
		this.resizeObserver.observe(this.canvasEl);
	}

	/** Toggles Freeze mode: locks every node in place except the interacted node + its 1st-level children (with brief inertia). */
	private toggleFreeze(): void {
		this.frozen = !this.frozen;
		this.clearFreezeInertiaTimer();
		this.activeFreeIds = null;
		this.freezeButtonEl.toggleClass("is-active", this.frozen);
		this.freezeButtonEl.setAttr("aria-pressed", String(this.frozen));
		this.freezeButtonEl.setAttr("title", this.frozen ? "Unfreeze layout" : "Freeze layout");
		this.canvasEl.toggleClass("is-frozen", this.frozen);
		if (this.frozen) {
			applyFreezeLocks(this.simNodes);
			this.simulation?.alphaTarget(0).velocityDecay(FROZEN_VELOCITY_DECAY).stop();
		} else {
			clearFreezeLocks(this.simNodes);
			this.simulation?.velocityDecay(DEFAULT_VELOCITY_DECAY);
		}
		this.renderStatus();
	}

	/** Lets temporarily unfrozen nodes (dragged + 1-level children, or newly spawned children) coast briefly with inertia, then re-freezes all nodes. */
	private scheduleFreezeInertiaStop(durationMs = FREEZE_INERTIA_MS): void {
		this.clearFreezeInertiaTimer();
		this.freezeInertiaTimer = window.setTimeout(() => {
			this.freezeInertiaTimer = null;
			if (!this.frozen || this.drag) return;
			this.activeFreeIds = null;
			applyFreezeLocks(this.simNodes);
			this.simulation?.alphaTarget(0).stop();
			this.updatePositions();
			this.syncViewportCulling();
		}, durationMs);
	}

	private renderStatus(): void {
		if (!this.statusEl) return;
		this.statusEl.empty();
		if (this.frozen) {
			const pill = this.statusEl.createEl("button", {
				cls: "fit-graph-status-pill is-frozen",
				attr: { type: "button", title: "Click to unfreeze layout" },
			});
			setIcon(pill.createSpan({ cls: "fit-graph-status-icon" }), "snowflake");
			pill.createSpan({ text: "Frozen" });
			pill.addEventListener("click", () => this.toggleFreeze());
		}
		if (this.scanningIds.size > 0) {
			this.statusEl.createSpan({ text: "Scanning links…", cls: "fit-graph-status-pill is-scanning" });
			return;
		}
		const newCount = this.newNodeIds.size;
		if (newCount > 0) {
			const pill = this.statusEl.createEl("button", {
				cls: "fit-graph-status-pill is-new",
				attr: { type: "button", title: "Click to clear new-file markers" },
			});
			pill.createSpan({ text: `${newCount} new` });
			pill.createSpan({ text: "×", cls: "fit-graph-status-clear" });
			pill.addEventListener("click", () => {
				this.newNodeIds.clear();
				this.updateClasses();
				this.renderStatus();
			});
		}
	}

	private zoomButton(parent: HTMLElement, text: string, label: string, onClick: () => void): HTMLElement {
		const button = parent.createEl("button", { text, cls: "fit-graph-zoom-button", attr: { "aria-label": label } });
		button.addEventListener("click", onClick);
		return button;
	}

	private closePopovers(): void {
		this.settingsEl?.remove();
		this.settingsEl = null;
		this.helpEl?.remove();
		this.helpEl = null;
		this.subjectsEl?.remove();
		this.subjectsEl = null;
	}

	private toggleSubjects(): void {
		if (this.subjectsEl) {
			this.subjectsEl.remove();
			this.subjectsEl = null;
			return;
		}
		this.closePopovers();
		this.subjectsEl = this.canvasEl.createDiv({ cls: "fit-graph-popover fit-graph-subjects" });
		this.renderSubjects();
		void this.loadSemesterSubjects();
	}

	/** In single-subject view, list the semester's other subjects so they can be opened & centered too. */
	private async loadSemesterSubjects(): Promise<void> {
		const semester = this.multiScope?.semester || this.active?.semester;
		if (!semester || this.multiScope) return;
		try {
			const list = await this.deps.backend().listSubjects(semester);
			this.semesterSubjects = list.map((s) => ({ code: s.code, title: s.title }));
		} catch {
			this.semesterSubjects = null;
		}
		if (this.subjectsEl) this.renderSubjects();
	}

	private renderSubjects(): void {
		const panel = this.subjectsEl;
		if (!panel) return;
		panel.empty();
		panel.createDiv({ text: "Subjects", cls: "fit-graph-settings-heading" });
		const groups = this.groups.filter((g) => g.nodeIds.some((id) => this.simNodeById.has(id)));
		if (groups.length === 0) {
			panel.createDiv({ text: "No subjects in view.", cls: "fit-graph-subjects-empty" });
		}
		const list = panel.createDiv({ cls: "fit-graph-subjects-list" });
		for (const group of groups) {
			const count = group.nodeIds.filter((id) => this.simNodeById.has(id)).length;
			const btn = list.createEl("button", {
				cls: `fit-graph-subject-item is-color-${group.colorIndex % GROUP_PALETTE_SIZE}`,
				attr: { type: "button", title: `Center ${group.label} on screen` },
			});
			btn.createSpan({ cls: "fit-graph-subject-dot" });
			btn.createSpan({ text: group.label, cls: "fit-graph-subject-label" });
			btn.createSpan({ text: String(count), cls: "fit-graph-subject-count" });
			btn.addEventListener("click", () => this.centerOnGroup(group.id));
		}
		if (groups.length > 1) {
			const fitAll = panel.createEl("button", { text: "Fit all", cls: "fit-graph-subjects-fit", attr: { type: "button" } });
			fitAll.addEventListener("click", () => this.fit(true));
		}

		// Single-subject view: offer the semester's other subjects (opens the subject, then fits it on screen).
		const semester = this.active?.semester;
		const others = this.multiScope || !semester ? [] : (this.semesterSubjects ?? []).filter((s) => s.code !== this.active?.subject);
		if (others.length > 0 && semester) {
			panel.createDiv({ text: "Other subjects", cls: "fit-graph-settings-heading" });
			const otherList = panel.createDiv({ cls: "fit-graph-subjects-list" });
			for (const subject of others) {
				const btn = otherList.createEl("button", {
					cls: "fit-graph-subject-item is-other",
					attr: { type: "button", title: `Open ${subject.code} centered on screen` },
				});
				btn.createSpan({ cls: "fit-graph-subject-dot" });
				btn.createSpan({ text: subject.title && subject.title !== subject.code ? `${subject.code} · ${subject.title}` : subject.code, cls: "fit-graph-subject-label" });
				btn.addEventListener("click", () => {
					this.closePopovers();
					void this.setSubject({ semester, subject: subject.code });
				});
			}
		}
	}

	/** Smoothly pans & zooms so the given subject/group zone sits centered on screen. */
	private centerOnGroup(groupId: string): void {
		const group = this.groups.find((g) => g.id === groupId);
		if (!group) return;
		const { width, height } = this.canvasSize();
		if (width === 0 || height === 0) return;
		const positions = new Map<string, Point>();
		for (const id of group.nodeIds) {
			const sim = this.simNodeById.get(id);
			if (sim) positions.set(id, { x: sim.x, y: sim.y });
		}
		const target = centerGroupViewport(group, positions, this.nodeRadii, width, height, this.config.nodeSizeMultiplier);
		if (!target) return;
		this.fitPending = false;
		this.animateViewportTo(target);
	}

	private toggleHelp(): void {
		if (this.helpEl) {
			this.helpEl.remove();
			this.helpEl = null;
			return;
		}
		this.closePopovers();
		const panel = this.canvasEl.createDiv({ cls: "fit-graph-popover fit-graph-help" });
		this.helpEl = panel;
		panel.createDiv({ text: "Legend", cls: "fit-graph-settings-heading" });
		const grid = panel.createDiv({ cls: "fit-graph-help-legend" });
		for (const entry of LEGEND) {
			const key = grid.createDiv({ cls: "fit-graph-key" });
			key.createSpan({ cls: `fit-graph-swatch ${entry.cls}` });
			key.createSpan({ text: entry.text });
		}
		panel.createDiv({ text: "Controls", cls: "fit-graph-settings-heading" });
		const tips = panel.createEl("ul", { cls: "fit-graph-help-tips" });
		tips.createEl("li", { text: "Click a gray node to scan depth-1 children (marks new files); click again to import." });
		tips.createEl("li", { text: "Double-click a note or section hub to jump straight to that file or section." });
		tips.createEl("li", { text: "Click the snowflake button to freeze the graph; dragged nodes + 1st-level children keep brief inertia, then stop." });
		tips.createEl("li", { text: "Subject zones separate into distinct blobs — tune Subject separation in Settings." });
		tips.createEl("li", { text: "Press Delete or right-click a node to convert it back to a link." });
	}

	private toggleSettings(): void {
		if (this.settingsEl) {
			this.settingsEl.remove();
			this.settingsEl = null;
			return;
		}
		this.closePopovers();
		this.settingsEl = this.canvasEl.createDiv({ cls: "fit-graph-popover fit-graph-settings" });
		this.renderSettings();
	}

	private renderSettings(): void {
		const panel = this.settingsEl;
		if (!panel) return;
		panel.empty();
		panel.createDiv({ text: "Display", cls: "fit-graph-settings-heading" });
		new Setting(panel).setName("Attachments").addToggle((toggle) =>
			toggle.setValue(this.config.showAttachments).onChange((value) => this.updateConfig({ showAttachments: value })),
		);
		new Setting(panel).setName("Arrows").addToggle((toggle) =>
			toggle.setValue(this.config.showArrow).onChange((value) => this.updateConfig({ showArrow: value })),
		);
		for (const key of DISPLAY_SLIDERS) this.sliderSetting(panel, key);
		panel.createDiv({ text: "Forces", cls: "fit-graph-settings-heading" });
		for (const key of FORCE_SLIDERS) this.sliderSetting(panel, key);
		new Setting(panel).addButton((button) =>
			button
				.setButtonText("Use Obsidian graph settings")
				.setTooltip("Forget changes made here and follow the vault's graph view settings")
				.onClick(() => void this.resetConfig()),
		);
	}

	private sliderSetting(panel: HTMLElement, key: GraphSliderKey): void {
		const { label, min, max, step } = GRAPH_SLIDERS[key];
		new Setting(panel).setName(label).addSlider((slider) =>
			slider
				.setLimits(min, max, step)
				.setValue(this.config[key])
				.setInstant(true)
				.setDynamicTooltip()
				.onChange((value) => {
					const patch: Partial<GraphConfig> = {};
					patch[key] = value;
					this.updateConfig(patch);
				}),
		);
	}

	private updateConfig(patch: Partial<GraphConfig>): void {
		const before = this.config;
		this.config = { ...before, ...patch };
		this.scheduleSave();
		this.applyConfig(before);
	}

	private async resetConfig(): Promise<void> {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
		const before = this.config;
		try {
			this.config = this.deps.graphConfig
				? { ...OBSIDIAN_GRAPH_DEFAULTS, ...(await this.deps.graphConfig.reset()) }
				: { ...OBSIDIAN_GRAPH_DEFAULTS };
		} catch (error) {
			new Notice(`Could not reset graph settings: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		this.applyConfig(before);
		this.renderSettings();
	}

	private applyConfig(before: GraphConfig): void {
		const config = this.config;
		this.contentEl.style.setProperty("--fit-graph-line-size", String(config.lineSizeMultiplier));
		this.updateLabelOpacity();
		const redraw =
			config.hiddenTypes.join(",") !== before.hiddenTypes.join(",") ||
			config.showAttachments !== before.showAttachments ||
			config.showArrow !== before.showArrow ||
			config.nodeSizeMultiplier !== before.nodeSizeMultiplier;
		if (redraw) {
			this.renderGraph(this.frozen ? 0 : REHEAT_ALPHA);
			return;
		}
		const forcesChanged = FORCE_SLIDERS.some((key) => config[key] !== before[key]);
		if (forcesChanged && this.simulation) {
			this.rebuildActiveSimulation(this.frozen ? 0 : REHEAT_ALPHA, true);
		}
	}

	private scheduleSave(): void {
		if (!this.deps.graphConfig) return;
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.saveConfig();
		}, SAVE_DELAY_MS);
	}

	private async saveConfig(): Promise<void> {
		try {
			await this.deps.graphConfig?.save({ ...this.config });
		} catch (error) {
			new Notice(`Could not save graph settings: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private canvasSize(): { width: number; height: number } {
		return { width: this.canvasEl.clientWidth, height: this.canvasEl.clientHeight };
	}

	private visibleNodes(): GraphNode[] {
		const hidden = new Set(this.config.hiddenTypes);
		return (this.layout?.nodes ?? []).filter(
			(n) => (this.config.showAttachments || n.kind !== "attachment") && (n.type === undefined || !hidden.has(n.type)),
		);
	}

	/** One chip per node type present in the subject; clicking one hides or shows that type (saved with the graph settings). */
	private renderTypeLegend(): void {
		this.typesEl.empty();
		const present = new Set((this.layout?.nodes ?? []).flatMap((n) => (n.type === undefined ? [] : [n.type])));
		const hidden = new Set(this.config.hiddenTypes);
		for (const type of Object.keys(NODE_TYPE_INFO) as NodeType[]) {
			if (!present.has(type)) continue;
			const info = NODE_TYPE_INFO[type];
			const chip = this.typesEl.createEl("button", {
				cls: `fit-graph-type-chip is-${nodeShape(type)}${hidden.has(type) ? " is-hidden" : ""}`,
				attr: { "aria-pressed": String(!hidden.has(type)), "aria-label": `${hidden.has(type) ? "Show" : "Hide"} ${info.label}` },
			});
			setIcon(chip.createSpan({ cls: "fit-graph-type-icon" }), info.icon);
			chip.createSpan({ text: info.label });
			chip.addEventListener("click", () => {
				const next = hidden.has(type) ? this.config.hiddenTypes.filter((t) => t !== type) : [...this.config.hiddenTypes, type];
				this.updateConfig({ hiddenTypes: next });
				this.renderTypeLegend();
			});
		}
	}

	private openExternal(node: GraphNode): void {
		if (node.url === undefined) return;
		if (this.deps.openUrl) this.deps.openUrl(node.url);
		else window.open(node.url);
	}

	/**
	 * First click on a gray node selects it and kicks off a read-only depth-1 preview scan (marking new files).
	 * Second click on the already-selected gray node imports it and updates its children.
	 */
	private handleGrayClick(node: GraphNode): void {
		const context = this.contextForNode(node);
		if (!context || !node.url || context.subject === ALL_SUBJECTS_VALUE) return;
		if (this.selectedId === node.id) {
			void this.importGrayNode(node);
			return;
		}
		this.selectedId = node.id;
		this.updateClasses();
		this.deps.onSelect({
			kind: "link",
			semester: context.semester,
			subject: context.subject,
			linkId: node.linkId ?? null,
			url: node.url,
			title: node.label,
			type: node.type,
			parentId: node.parentItemId ?? null,
			reason: node.reason,
		});
		if (this.deps.scanNode && !this.scannedUrls.has(node.url) && !this.scanningIds.has(node.id)) {
			void this.scanNodePreview(node);
		}
	}

	/** Read-only depth-1 scan of `node.url`: merges newly discovered children & sections with smooth parent-outward growth. */
	private async scanNodePreview(node: GraphNode): Promise<void> {
		const context = this.contextForNode(node);
		const url = node.url;
		if (!context || context.subject === ALL_SUBJECTS_VALUE || !url || !this.deps.scanNode || this.scanningIds.has(node.id)) return;
		const loadToken = this.loading;
		this.scanningIds.add(node.id);
		this.updateClasses();
		this.renderStatus();
		try {
			const result = await this.deps.scanNode(context, url);
			if (loadToken !== this.loading || !this.baseLayout) return;
			this.scannedUrls.set(url, { anchorNodeId: node.id, result });
			const prevIds = new Set(this.simNodes.map((s) => s.id));
			this.layout = this.buildEffectiveLayout(this.baseLayout);
			const addedNodes = this.layout.nodes.filter((n) => !prevIds.has(n.id));
			const addedIds = new Set(addedNodes.map((n) => n.id));
			for (const n of addedNodes) {
				if (n.isNew) this.newNodeIds.add(n.id);
			}
			this.renderTypeLegend();
			if (addedIds.size > 0) {
				this.markSpawning(addedIds);
				this.mergeLayoutLive(addedIds);
			}
			const newCount = result.children.filter((c) => c.is_new).length;
			if (newCount > 0) {
				new Notice(`${node.label}: found ${newCount} new ${newCount === 1 ? "file" : "files"} (click again to import)`);
			}
		} catch (error) {
			new Notice(`Scan failed: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.scanningIds.delete(node.id);
			this.updateClasses();
			this.renderStatus();
		}
	}

	/** Incrementally merges newly added preview nodes into the live simulation without redrawing existing SVG elements. */
	private mergeLayoutLive(spawnIds: ReadonlySet<string>): void {
		const layout = this.layout;
		if (!layout || !this.simulation || !this.svgEl) {
			this.renderGraph(GROWTH_ALPHA, spawnIds);
			return;
		}
		const visible = this.visibleNodes();
		const seeded = seedNodes(layout, visible, this.positions, { spawnFromParent: spawnIds });
		const byId = new Map<string, SimNode>();
		const nextSimNodes: SimNode[] = [];
		for (const candidate of seeded) {
			const existing = this.simNodeById.get(candidate.id);
			if (existing) {
				existing.node = candidate.node;
				nextSimNodes.push(existing);
				byId.set(existing.id, existing);
			} else {
				nextSimNodes.push(candidate);
				byId.set(candidate.id, candidate);
				this.positions.set(candidate.id, candidate);
			}
		}
		const allEdges = layout.edges.filter((e) => byId.has(e.from) && byId.has(e.to));
		const allLinks: SimLink[] = allEdges.map((e) => ({ id: e.id, from: e.from, to: e.to, source: e.from, target: e.to }));

		this.simNodes = nextSimNodes;
		this.simNodeById = byId;
		this.allEdges = allEdges;
		this.edgeById = new Map(allEdges.map((e) => [e.id, e]));
		this.neighbours = neighbourMap(allLinks);
		const grouped = detectGraphGroups(visible, allEdges);
		this.groups = grouped.groups;
		this.nodeGroup = grouped.nodeGroup;
		if (this.subjectsEl) this.renderSubjects();

		if (this.frozen) {
			this.activeFreeIds = new Set(spawnIds);
			applyFreezeLocks(this.simNodes, this.activeFreeIds);
			this.simulation.velocityDecay(FROZEN_VELOCITY_DECAY);
		}

		this.syncViewportCulling();
		this.rebuildActiveSimulation(GROWTH_ALPHA, true);
		if (this.frozen) this.scheduleFreezeInertiaStop(FREEZE_INERTIA_MS);
	}

	private async importGrayNode(node: GraphNode): Promise<void> {
		const context = this.contextForNode(node);
		const url = node.url;
		if (!context || context.subject === ALL_SUBJECTS_VALUE || !url || this.importingIds.has(node.id)) return;
		const importer = this.deps.importNode
			? () => this.deps.importNode!(context, { url, parentId: node.parentItemId ?? null, linkId: node.linkId ?? null })
			: this.deps.importLinks
				? () => this.deps.importLinks!(context, [url])
				: null;
		if (!importer) return;
		this.importingIds.add(node.id);
		this.updateClasses();
		new Notice(`Importing ${node.label}…`);
		try {
			const loadBefore = this.loading;
			await importer();
			this.scannedUrls.delete(url);
			if (this.loading === loadBefore) await this.refresh();
		} catch (error) {
			new Notice(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.importingIds.delete(node.id);
			this.updateClasses();
		}
	}

	/** Graph deletion: delete node and its children, leaving a gray `link` node in place. */
	private async deleteGraphNode(node: GraphNode): Promise<void> {
		const context = this.contextForNode(node);
		const targetId = node.itemId ?? node.address;
		if (!context || context.subject === ALL_SUBJECTS_VALUE || !targetId) return;
		try {
			const loadBefore = this.loading;
			if (this.deps.deleteNode) await this.deps.deleteNode(context, targetId);
			else await this.deps.backend().deleteNode(context.semester, context.subject, targetId);
			this.selectedId = null;
			if (this.loading === loadBefore) await this.refresh();
		} catch (error) {
			new Notice(`Delete failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private async removeGrayNode(node: GraphNode): Promise<void> {
		const context = this.contextForNode(node);
		if (!context || context.subject === ALL_SUBJECTS_VALUE || !node.linkId) return;
		try {
			await this.deps.backend().removeItem(context.semester, context.subject, node.linkId);
			this.selectedId = null;
			await this.refresh();
		} catch (error) {
			new Notice(`Remove failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private itemMenu(event: MouseEvent, node: GraphNode): void {
		event.preventDefault();
		const context = this.contextForNode(node);
		const menu = new Menu();
		if (node.path) {
			menu.addItem((item) => item.setTitle("Open study note").setIcon("file-text").onClick(() => void this.openNote(node)));
		}
		if (node.url && this.deps.scanNode && context && context.subject !== ALL_SUBJECTS_VALUE) {
			menu.addItem((item) =>
				item
					.setTitle("Scan links (depth 1)")
					.setIcon("radar")
					.onClick(() => void this.scanNodePreview(node)),
			);
		}
		if (node.url) {
			menu.addItem((item) => item.setTitle("Open source URL").setIcon("external-link").onClick(() => this.openExternal(node)));
		}
		if (context && context.subject !== ALL_SUBJECTS_VALUE && (node.itemId || node.address)) {
			menu.addItem((item) =>
				item
					.setTitle("Delete node (keep link)")
					.setIcon("unlink")
					.onClick(() => void this.deleteGraphNode(node)),
			);
		}
		menu.showAtMouseEvent(event);
	}

	private sectionMenu(event: MouseEvent, node: GraphNode): void {
		if (!this.layout) return;
		const target = sectionTarget(node, new Map(this.layout.nodes.map((n) => [n.id, n])), true);
		if (target === null) return;
		event.preventDefault();
		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setTitle("Jump to section in note")
				.setIcon("corner-down-right")
				.onClick(() => void this.openSection(node, true)),
		);
		menu.showAtMouseEvent(event);
	}

	private externalMenu(event: MouseEvent, node: GraphNode): void {
		const url = node.url;
		if (url === undefined) return;
		event.preventDefault();
		const menu = new Menu();
		const context = this.contextForNode(node);
		const validContext = context !== null && context.subject !== ALL_SUBJECTS_VALUE;
		if (validContext && this.deps.scanNode) {
			menu.addItem((item) =>
				item
					.setTitle("Scan links (depth 1)")
					.setIcon("radar")
					.onClick(() => void this.scanNodePreview(node)),
			);
		}
		if (validContext && (this.deps.importNode || this.deps.importLinks)) {
			menu.addItem((item) =>
				item
					.setTitle("Import node & children")
					.setIcon("download")
					.onClick(() => void this.importGrayNode(node)),
			);
		}
		menu.addItem((item) => item.setTitle("Open in browser").setIcon("external-link").onClick(() => this.openExternal(node)));
		if (validContext && node.linkId) {
			menu.addItem((item) =>
				item
					.setTitle("Remove link completely")
					.setIcon("trash-2")
					.onClick(() => void this.removeGrayNode(node)),
			);
		}
		menu.showAtMouseEvent(event);
	}

	private fitViewportForNodes(nodes: readonly SimNode[], width: number, height: number, padding?: number): Viewport {
		const size = this.config.nodeSizeMultiplier;
		const placed = nodes.map((s) => ({ ...s.node, x: s.x, y: s.y, r: s.node.r * size }));
		return fitViewport(boundsOf(placed), width, height, padding);
	}

	private fit(animate = false): void {
		if (!this.layout) return;
		const { width, height } = this.canvasSize();
		if (width === 0 || height === 0) return;
		this.fitPending = false;
		const target = this.fitViewportForNodes(this.simNodes, width, height);
		if (animate) this.animateViewportTo(target);
		else {
			this.cancelZoomAnimation();
			this.setViewport(target, { deferSimRebind: true });
			this.rebuildActiveSimulation(0, false);
		}
	}

	private zoomToFolder(relativeFolder: string, animate = true): void {
		if (!this.layout || !this.data) return;
		const { width, height } = this.canvasSize();
		if (width === 0 || height === 0) {
			this.pendingZoomFolder = relativeFolder;
			return;
		}
		this.fitPending = false;
		const matchedGraphNodes = nodesForFolder(this.layout, this.data, relativeFolder);
		const matchedSimNodes = matchedGraphNodes
			.map((n) => this.simNodeById.get(n.id))
			.filter((s): s is SimNode => s !== undefined);
		const target =
			matchedSimNodes.length > 0
				? this.fitViewportForNodes(matchedSimNodes, width, height, SECTION_ZOOM_PADDING)
				: this.fitViewportForNodes(this.simNodes, width, height);
		if (animate) this.animateViewportTo(target);
		else {
			this.cancelZoomAnimation();
			this.setViewport(target, { deferSimRebind: true });
			this.rebuildActiveSimulation(0, false);
		}
	}

	private cancelZoomAnimation(): void {
		if (this.zoomAnimFrame !== null) {
			cancelAnimationFrame(this.zoomAnimFrame);
			this.zoomAnimFrame = null;
		}
	}

	private animateViewportTo(target: Viewport): void {
		this.cancelZoomAnimation();
		this.cancelSimRebind();
		const start = { ...this.viewport };
		const startedAt = performance.now();
		const step = (now: number): void => {
			const rawT = Math.min(1, (now - startedAt) / ZOOM_ANIM_MS);
			const t = 1 - (1 - rawT) ** 3;
			this.setViewport(
				{
					scale: start.scale + (target.scale - start.scale) * t,
					tx: start.tx + (target.tx - start.tx) * t,
					ty: start.ty + (target.ty - start.ty) * t,
				},
				{ deferSimRebind: true },
			);
			if (rawT < 1) {
				this.zoomAnimFrame = requestAnimationFrame(step);
			} else {
				this.zoomAnimFrame = null;
				this.rebuildActiveSimulation(0, false);
			}
		};
		this.zoomAnimFrame = requestAnimationFrame(step);
	}

	private zoomBy(factor: number): void {
		this.cancelZoomAnimation();
		const { width, height } = this.canvasSize();
		this.fitPending = false;
		this.setViewport(zoomAt(this.viewport, factor, width / 2, height / 2));
	}

	private setViewport(viewport: Viewport, options?: { deferSimRebind?: boolean }): void {
		this.viewport = viewport;
		this.worldEl?.setAttribute("transform", `translate(${viewport.tx} ${viewport.ty}) scale(${viewport.scale})`);
		this.zoomLabelEl.setText(`${zoomPercent(viewport)}%`);
		this.updateLabelOpacity();
		this.syncViewportCulling();
		if (!options?.deferSimRebind) this.scheduleSimRebind();
	}

	private updateLabelOpacity(): void {
		const opacity = labelOpacity(this.viewport.scale, this.config.textFadeMultiplier);
		this.canvasEl.style.setProperty("--fit-graph-label-opacity", opacity.toFixed(2));
	}

	private toWorld(event: PointerEvent): Point {
		const rect = this.svgEl?.getBoundingClientRect();
		return {
			x: (event.clientX - (rect?.left ?? 0) - this.viewport.tx) / this.viewport.scale,
			y: (event.clientY - (rect?.top ?? 0) - this.viewport.ty) / this.viewport.scale,
		};
	}

	private cancelSimRebind(): void {
		if (this.simRebindTimer !== null) {
			window.clearTimeout(this.simRebindTimer);
			this.simRebindTimer = null;
		}
	}

	/** Rebind the viewport-culled active subset after pan/zoom WITHOUT reheating physics (camera stays rock-solid). */
	private scheduleSimRebind(): void {
		if (!this.simulation) return;
		this.cancelSimRebind();
		this.simRebindTimer = window.setTimeout(() => {
			this.simRebindTimer = null;
			this.rebuildActiveSimulation(0, false);
		}, SIM_REBIND_DELAY_MS);
	}

	private rebuildActiveSimulation(reheatAlpha?: number, force = false): void {
		if (!this.simulation) return;
		const { width, height } = this.canvasSize();
		if (width === 0 || height === 0) return;
		const simRect = viewportWorldRect(this.viewport, width, height, VIEWPORT_SIM_MARGIN_PX);
		const subset = activeSimulationSubset(
			this.simNodes,
			this.allEdges,
			simRect,
			this.config.nodeSizeMultiplier,
			this.drag?.id ?? null,
		);

		let changed = force || subset.onScreenIds.size !== this.activeSimNodeIds.size;
		if (!changed) {
			for (const id of subset.onScreenIds) {
				if (!this.activeSimNodeIds.has(id)) {
					changed = true;
					break;
				}
			}
		}
		if (!changed) return;

		this.activeSimNodeIds = subset.onScreenIds;
		const isPartialSubset = subset.onScreenIds.size < this.simNodes.length;
		rebindSimulation(this.simulation, subset.nodes, subset.links, this.config, isPartialSubset, this.nodeGroup);
		this.simulation.velocityDecay(this.frozen ? FROZEN_VELOCITY_DECAY : DEFAULT_VELOCITY_DECAY);
		if (subset.nodes.length === 0) {
			this.simulation.stop();
		} else if (this.frozen && !this.drag && !this.activeFreeIds) {
			this.simulation.alphaTarget(0).stop();
		} else if (reheatAlpha !== undefined && reheatAlpha > this.simulation.alphaMin()) {
			this.simulation.alpha(reheatAlpha).restart();
		}
	}

	/**
	 * Updates or viewport-culls the soft radial-gradient background zones for each subject/branch group.
	 */
	private renderZones(): void {
		const zonesLayer = this.zonesLayerEl;
		if (!zonesLayer) return;
		if (this.groups.length === 0) {
			for (const entry of this.zoneEls.values()) entry.group.remove();
			this.zoneEls.clear();
			return;
		}
		const { width, height } = this.canvasSize();
		if (width === 0 || height === 0) return;

		const rect = viewportWorldRect(this.viewport, width, height, VIEWPORT_DOM_MARGIN_PX);
		const zones = computeGroupZones(this.groups, this.simNodeById, this.nodeRadii, this.config.nodeSizeMultiplier);
		const mounted = new Set<string>();

		for (const zone of zones) {
			if (!isZoneInRect(zone, rect)) continue;
			mounted.add(zone.group.id);
			let entry = this.zoneEls.get(zone.group.id);
			if (!entry) {
				const groupEl = svgEl(zonesLayer, "g", {}, `fit-graph-zone is-color-${zone.group.colorIndex}`);
				const pathEl = svgEl(
					groupEl,
					"path",
					{ fill: `url(#${this.zoneGradPrefix}-${zone.group.colorIndex})` },
					"fit-graph-zone-fill",
				);
				const labelEl = svgEl(groupEl, "text", {}, "fit-graph-zone-label");
				labelEl.textContent = zone.group.label;
				entry = { group: groupEl, path: pathEl, label: labelEl };
				this.zoneEls.set(zone.group.id, entry);
			}
			entry.path.setAttribute("d", zone.path);
			entry.label.setAttribute("x", coord(zone.labelX));
			entry.label.setAttribute("y", coord(zone.labelY));
		}

		for (const [id, entry] of this.zoneEls) {
			if (!mounted.has(id)) {
				entry.group.remove();
				this.zoneEls.delete(id);
			}
		}
	}

	/**
	 * Mounts SVG DOM elements ONLY for nodes and edges intersecting the visible viewport (plus a small margin),
	 * and unmounts elements that leave the screen so off-screen graph geometry is never rendered.
	 */
	private syncViewportCulling(): void {
		const nodesLayer = this.nodesLayerEl;
		const edgesLayer = this.edgesLayerEl;
		if (!nodesLayer || !edgesLayer) return;
		const { width, height } = this.canvasSize();
		if (width === 0 || height === 0) return;

		this.renderZones();

		const rect = viewportWorldRect(this.viewport, width, height, VIEWPORT_DOM_MARGIN_PX);
		const size = this.config.nodeSizeMultiplier;
		const arrowGap = this.config.showArrow ? 2 : 0;
		const lit = this.hoverId === null ? null : (this.neighbours.get(this.hoverId) ?? new Set<string>());

		for (const sim of this.simNodes) {
			const shouldMount =
				sim.id === this.drag?.id ||
				sim.id === this.hoverId ||
				this.spawningIds.has(sim.id) ||
				isNodeInRect(sim, sim.node.r, sim.node.kind, rect, size);
			const existing = this.nodeEls.get(sim.id);
			if (shouldMount && !existing) {
				const el = this.renderNode(nodesLayer, sim);
				el.setAttribute("transform", `translate(${coord(sim.x)} ${coord(sim.y)})`);
				el.toggleClass("is-dim", !matchesFilter(sim.node, this.filter));
				el.toggleClass("is-selected", sim.id === this.selectedId);
				el.toggleClass("is-importing", this.importingIds.has(sim.id));
				el.toggleClass("is-scanning", this.scanningIds.has(sim.id));
				el.toggleClass("is-new", this.newNodeIds.has(sim.id) || Boolean(sim.node.isNew));
				el.toggleClass("is-spawning", this.spawningIds.has(sim.id));
				if (this.hoverId !== null) {
					el.toggleClass("is-highlight", sim.id === this.hoverId || (lit?.has(sim.id) ?? false));
				}
				this.nodeEls.set(sim.id, el);
			} else if (!shouldMount && existing) {
				existing.remove();
				this.nodeEls.delete(sim.id);
			}
		}

		for (const edge of this.allEdges) {
			const from = this.simNodeById.get(edge.from);
			const to = this.simNodeById.get(edge.to);
			const shouldMount = from !== undefined && to !== undefined && isEdgeInRect(from, to, rect);
			const existing = this.edgeEls.get(edge.id);
			if (shouldMount && !existing) {
				const isPreview = Boolean(to.node.preview);
				const line = svgEl(edgesLayer, "line", {}, isPreview ? "fit-graph-edge is-preview" : "fit-graph-edge");
				if (this.config.showArrow) line.setAttribute("marker-end", `url(#${this.arrowId})`);
				if (this.hoverId !== null) {
					line.toggleClass("is-highlight", edge.from === this.hoverId || edge.to === this.hoverId);
				}
				this.positionEdgeLine(line, from, to, size, arrowGap);
				this.edgeEls.set(edge.id, line);
			} else if (!shouldMount && existing) {
				existing.remove();
				this.edgeEls.delete(edge.id);
			}
		}
	}

	private positionEdgeLine(
		line: SVGLineElement,
		from: SimNode,
		to: SimNode,
		size: number,
		arrowGap: number,
	): void {
		const segment = edgeSegment(from, from.node.r * size, to, to.node.r * size + arrowGap);
		if (!segment) {
			line.setAttribute("visibility", "hidden");
			return;
		}
		line.setAttribute("visibility", "visible");
		line.setAttribute("x1", coord(segment.x1));
		line.setAttribute("y1", coord(segment.y1));
		line.setAttribute("x2", coord(segment.x2));
		line.setAttribute("y2", coord(segment.y2));
	}

	private stopSimulation(): void {
		this.cancelSimRebind();
		this.simulation?.on("tick", null).on("end", null).stop();
		this.simulation = null;
		this.activeSimNodeIds.clear();
		this.drag = null;
	}

	private clearCanvas(): void {
		this.cancelZoomAnimation();
		this.clearFreezeInertiaTimer();
		this.stopSimulation();
		this.svgEl?.remove();
		this.svgEl = null;
		this.worldEl = null;
		this.zonesLayerEl = null;
		this.edgesLayerEl = null;
		this.nodesLayerEl = null;
		this.zoneEls.clear();
		this.nodeEls.clear();
		this.edgeEls.clear();
		this.hoverId = null;
		this.overlayEl.empty();
	}

	private showMessage(text: string): void {
		this.clearCanvas();
		this.overlayEl.createDiv({ text, cls: "fit-graph-message" });
	}

	private showError(error: unknown): void {
		this.clearCanvas();
		const box = this.overlayEl.createDiv({ cls: "fit-graph-error" });
		if (error instanceof BackendError) {
			box.createDiv({ text: `${error.command}: ${error.code}`, cls: "fit-graph-error-code" });
			box.createDiv({ text: error.message });
		} else {
			box.createDiv({ text: error instanceof Error ? error.message : String(error) });
		}
	}

	/**
	 * Rebuild the SVG and the viewport-culled simulation. Only nodes and edges inside the
	 * visible viewport are mounted in the DOM or calculated by d3-force.
	 */
	private renderGraph(reheat: number, spawnIds?: ReadonlySet<string>): void {
		const layout = this.layout;
		if (!layout) return;

		// Carry over live positions by URL so a gray link promoted to an imported item stays right in place.
		const posByUrl = new Map<string, Point>();
		for (const sim of this.simNodes) {
			if (sim.node.url) posByUrl.set(sim.node.url, { x: sim.x, y: sim.y });
		}
		for (const node of layout.nodes) {
			if (!this.positions.has(node.id) && node.url && posByUrl.has(node.url)) {
				this.positions.set(node.id, posByUrl.get(node.url)!);
			}
		}

		this.clearCanvas();

		const visible = this.visibleNodes();
		const nodes = seedNodes(layout, visible, this.positions, spawnIds ? { spawnFromParent: spawnIds } : undefined);
		const known = nodes.filter((n) => this.positions.has(n.id)).length;
		const byId = new Map<string, SimNode>(nodes.map((n) => [n.id, n]));
		const allEdges = layout.edges.filter((e) => byId.has(e.from) && byId.has(e.to));
		const allLinks: SimLink[] = allEdges.map((e) => ({ id: e.id, from: e.from, to: e.to, source: e.from, target: e.to }));

		const grouped = detectGraphGroups(visible, allEdges);
		this.groups = grouped.groups;
		this.nodeGroup = grouped.nodeGroup;
		this.nodeRadii = new Map(nodes.map((n) => [n.id, n.node.r]));

		this.simNodes = nodes;
		this.simNodeById = byId;
		this.allEdges = allEdges;
		this.edgeById = new Map(allEdges.map((e) => [e.id, e]));
		this.neighbours = neighbourMap(allLinks);
		if (this.subjectsEl) this.renderSubjects();
		for (const node of nodes) this.positions.set(node.id, node);

		const svg = svgEl(this.canvasEl, "svg", { role: "group", "aria-label": "Study graph" }, "fit-graph-svg");
		this.svgEl = svg;
		const defs = svgEl(svg, "defs");
		for (let i = 0; i < GROUP_PALETTE_SIZE; i++) {
			const grad = svgEl(
				defs,
				"radialGradient",
				{ id: `${this.zoneGradPrefix}-${i}`, cx: "50%", cy: "50%", r: "65%" },
				`fit-graph-zone-grad is-color-${i}`,
			);
			svgEl(grad, "stop", { offset: "0%", "stop-opacity": "0.24" }, "fit-graph-zone-stop");
			svgEl(grad, "stop", { offset: "65%", "stop-opacity": "0.11" }, "fit-graph-zone-stop");
			svgEl(grad, "stop", { offset: "100%", "stop-opacity": "0.02" }, "fit-graph-zone-stop");
		}
		if (this.config.showArrow) {
			const marker = svgEl(defs, "marker", {
				id: this.arrowId,
				viewBox: "0 0 10 10",
				refX: 10,
				refY: 5,
				markerWidth: ARROW_SIZE,
				markerHeight: ARROW_SIZE,
				markerUnits: "userSpaceOnUse",
				orient: "auto",
			});
			svgEl(marker, "path", { d: "M0,0L10,5L0,10z" }, "fit-graph-arrow");
		}
		this.worldEl = svgEl(svg, "g", {}, "fit-graph-world");
		this.zonesLayerEl = svgEl(this.worldEl, "g", {}, "fit-graph-zones");
		this.edgesLayerEl = svgEl(this.worldEl, "g", {}, "fit-graph-edges");
		this.nodesLayerEl = svgEl(this.worldEl, "g", {}, "fit-graph-nodes");

		const { width, height } = this.canvasSize();
		const hasSize = width > 0 && height > 0;
		let didWholeFit = false;
		if (hasSize) {
			if (this.pendingZoomFolder !== null && this.data) {
				const folder = this.pendingZoomFolder;
				this.pendingZoomFolder = null;
				this.fitPending = false;
				const matched = nodesForFolder(layout, this.data, folder)
					.map((n) => byId.get(n.id))
					.filter((s): s is SimNode => s !== undefined);
				this.viewport =
					matched.length > 0
						? this.fitViewportForNodes(matched, width, height, SECTION_ZOOM_PADDING)
						: this.fitViewportForNodes(nodes, width, height);
			} else if (this.fitPending) {
				this.fitPending = false;
				this.viewport = this.fitViewportForNodes(nodes, width, height);
				didWholeFit = true;
			}
		}

		// Create the force simulation ONLY over the viewport-culled active subset.
		const initialSubset = hasSize
			? activeSimulationSubset(
					nodes,
					allEdges,
					viewportWorldRect(this.viewport, width, height, VIEWPORT_SIM_MARGIN_PX),
					this.config.nodeSizeMultiplier,
					null,
				)
			: { nodes: [] as SimNode[], links: [] as SimLink[], onScreenIds: new Set<string>() };

		const isPartialSubset = initialSubset.onScreenIds.size < nodes.length;
		const { simulation } = createSimulation(
			initialSubset.nodes,
			initialSubset.links,
			this.config,
			isPartialSubset,
			this.nodeGroup,
		);
		this.simulation = simulation;
		this.activeSimNodeIds = initialSubset.onScreenIds;

		if (known === 0 && initialSubset.nodes.length > 0) {
			const ticks =
				initialSubset.nodes.length > LARGE_GRAPH_WARMUP_THRESHOLD ? LARGE_GRAPH_WARMUP_TICKS : WARMUP_TICKS;
			simulation.tick(ticks);
			if (didWholeFit && hasSize) {
				this.viewport = this.fitViewportForNodes(nodes, width, height);
			}
		}

		if (this.frozen) {
			if (spawnIds && spawnIds.size > 0) {
				const free = new Set<string>(spawnIds);
				this.activeFreeIds = free;
				applyFreezeLocks(nodes, free);
			} else {
				this.activeFreeIds = null;
				applyFreezeLocks(nodes);
			}
			simulation.velocityDecay(FROZEN_VELOCITY_DECAY);
		} else {
			this.activeFreeIds = null;
			clearFreezeLocks(nodes);
			simulation.velocityDecay(DEFAULT_VELOCITY_DECAY);
		}

		simulation.on("tick", () => this.updatePositions());
		simulation.on("end", () => this.syncViewportCulling());
		this.attachPanZoom(svg);
		if (layout.nodes.length === 1) {
			this.overlayEl.createDiv({ text: "No sections or items in this subject yet.", cls: "fit-graph-message" });
		}

		// Apply viewport transform and mount only the on-screen SVG zones/nodes/edges.
		this.setViewport(this.viewport, { deferSimRebind: true });

		if (this.frozen) {
			if (spawnIds && spawnIds.size > 0 && initialSubset.nodes.length > 0) {
				simulation.alpha(GROWTH_ALPHA).restart();
				this.scheduleFreezeInertiaStop();
			} else {
				simulation.alphaTarget(0).stop();
			}
			return;
		}

		const alpha = known === 0 ? simulation.alpha() : known < nodes.length ? Math.max(reheat, GROWTH_ALPHA) : reheat;
		if (initialSubset.nodes.length > 0 && alpha > simulation.alphaMin()) {
			simulation.alpha(alpha).restart();
		}
	}

	/** Updates transforms ONLY for currently mounted on-screen zones, nodes, and edges. */
	private updatePositions(): void {
		const size = this.config.nodeSizeMultiplier;
		const arrowGap = this.config.showArrow ? 2 : 0;
		this.renderZones();
		for (const [id, el] of this.nodeEls) {
			const node = this.simNodeById.get(id);
			if (node) el.setAttribute("transform", `translate(${coord(node.x)} ${coord(node.y)})`);
		}
		for (const [id, line] of this.edgeEls) {
			const edge = this.edgeById.get(id);
			if (!edge) continue;
			const from = this.simNodeById.get(edge.from);
			const to = this.simNodeById.get(edge.to);
			if (!from || !to) continue;
			this.positionEdgeLine(line, from, to, size, arrowGap);
		}
	}

	private updateClasses(): void {
		for (const [id, el] of this.nodeEls) {
			const sim = this.simNodeById.get(id);
			if (!sim) continue;
			el.toggleClass("is-dim", !matchesFilter(sim.node, this.filter));
			el.toggleClass("is-selected", id === this.selectedId);
			el.toggleClass("is-importing", this.importingIds.has(id));
			el.toggleClass("is-scanning", this.scanningIds.has(id));
			el.toggleClass("is-new", this.newNodeIds.has(id) || Boolean(sim.node.isNew));
		}
	}

	private setHover(id: string | null): void {
		if (this.hoverId === id) return;
		this.hoverId = id;
		const lit = id === null ? null : (this.neighbours.get(id) ?? new Set<string>());
		this.svgEl?.toggleClass("is-hovering", id !== null);
		for (const [nodeId, el] of this.nodeEls) el.toggleClass("is-highlight", nodeId === id || (lit?.has(nodeId) ?? false));
		for (const [edgeId, line] of this.edgeEls) {
			const edge = this.edgeById.get(edgeId);
			line.toggleClass("is-highlight", id !== null && edge !== undefined && (edge.from === id || edge.to === id));
		}
	}

	private renderTypeIcon(parent: Element, type: NodeType, r: number): void {
		const size = Math.min(20, Math.max(10, r * 1.05));
		const half = size / 2;
		const iconSvg = svgEl(
			parent,
			"svg",
			{
				x: coord(-half),
				y: coord(-half),
				width: coord(size),
				height: coord(size),
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				"stroke-width": 2,
				"stroke-linecap": "round",
				"stroke-linejoin": "round",
			},
			"fit-graph-icon",
		);
		for (const primitive of NODE_TYPE_SVG[type]) {
			svgEl(iconSvg, primitive.tag, primitive.attrs);
		}
	}

	private renderNode(parent: Element, sim: SimNode): SVGGElement {
		const node = sim.node;
		const r = node.r * this.config.nodeSizeMultiplier;
		const classes = ["fit-graph-node", `is-${node.kind}`, `is-${node.tone}`];
		if (node.dashed) classes.push("is-dashed");
		if (node.gray) classes.push("is-gray");
		if (node.preview) classes.push("is-preview");
		if (node.isNew || this.newNodeIds.has(node.id)) classes.push("is-new");
		const group = svgEl(parent, "g", {}, classes.join(" "));
		svgEl(group, "title").textContent = this.nodeTooltip(node);
		// Inner wrapper isolates CSS growth/scale animation from outer SVG `translate(x y)`.
		const inner = svgEl(group, "g", {}, "fit-graph-node-inner");

		if (node.kind === "item") {
			group.setAttribute("tabindex", "0");
			group.setAttribute("role", "button");
			group.setAttribute("aria-label", this.nodeTooltip(node));
			svgEl(inner, "circle", { r: r + SELECTION_RING_GAP }, "fit-graph-ring");
			group.addEventListener("click", () => {
				if (!this.suppressClick) this.select(node);
			});
			group.addEventListener("dblclick", () => void this.openNote(node));
			group.addEventListener("contextmenu", (event) => this.itemMenu(event, node));
			group.addEventListener("keydown", (event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					this.select(node);
				} else if (event.key === "Delete" || event.key === "Backspace") {
					event.preventDefault();
					void this.deleteGraphNode(node);
				}
			});
		}
		if (node.kind === "external") {
			group.setAttribute("tabindex", "0");
			group.setAttribute("role", "button");
			group.setAttribute("aria-label", node.title);
			svgEl(inner, "circle", { r: r + SELECTION_RING_GAP }, "fit-graph-ring");
			group.addEventListener("click", () => {
				if (!this.suppressClick) this.handleGrayClick(node);
			});
			group.addEventListener("contextmenu", (event) => this.externalMenu(event, node));
			group.addEventListener("keydown", (event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					this.handleGrayClick(node);
				}
			});
		}
		if (node.kind === "section" && node.links !== undefined) {
			const isPageSectionNode = node.links.hub === null && node.links.page === null && node.links.foundIn !== null;
			group.setAttribute("tabindex", "0");
			group.setAttribute("role", "button");
			group.setAttribute("aria-label", this.nodeTooltip(node));
			svgEl(inner, "circle", { r: r + SELECTION_RING_GAP }, "fit-graph-ring");
			group.addEventListener("click", () => {
				if (this.suppressClick) return;
				if (isPageSectionNode) {
					this.selectedId = node.id;
					this.updateClasses();
				} else {
					void this.openSection(node, false);
				}
			});
			group.addEventListener("dblclick", () => void this.openSection(node, true));
			group.addEventListener("contextmenu", (event) => this.sectionMenu(event, node));
			group.addEventListener("keydown", (event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					void this.openSection(node, isPageSectionNode);
				}
			});
		}
		group.addEventListener("pointerenter", () => this.setHover(node.id));
		group.addEventListener("pointerleave", () => {
			if (!this.drag) this.setHover(null);
		});
		group.addEventListener("pointerdown", (event) => this.startDrag(event, sim, group));
		group.addEventListener("pointermove", (event) => this.moveDrag(event, sim, group));
		group.addEventListener("pointerup", (event) => this.endDrag(event, sim, group));
		group.addEventListener("pointercancel", (event) => this.endDrag(event, sim, group));

		const shape = node.type === undefined ? null : nodeShape(node.type);
		if (node.type !== undefined) group.addClass(`is-type-${node.type}`);
		if (node.kind === "section") {
			svgEl(inner, "rect", { x: -r, y: -r, width: r * 2, height: r * 2, rx: SECTION_CORNER }, "fit-graph-body");
		} else if (shape === "square") {
			const side = r * 0.9;
			svgEl(inner, "rect", { x: -side, y: -side, width: side * 2, height: side * 2, rx: r * 0.25 }, "fit-graph-body");
		} else if (shape === "diamond") {
			svgEl(inner, "polygon", { points: `0,${-r} ${r},0 0,${r} ${-r},0` }, "fit-graph-body");
		} else {
			svgEl(inner, "circle", { r }, "fit-graph-body");
		}

		if (node.kind === "course") {
			svgEl(inner, "text", { y: 0 }, "fit-graph-hub-text").textContent = node.label;
		} else if ((node.kind === "item" || node.kind === "external") && node.type !== undefined) {
			this.renderTypeIcon(inner, node.type, r);
		}
		if (node.kind === "item") {
			const statusText = node.state === "done" ? "✓" : node.rating !== null ? String(node.rating) : "";
			if (statusText !== "") {
				const bx = r * 0.72;
				const by = -r * 0.72;
				const pill = svgEl(inner, "g", { transform: `translate(${coord(bx)} ${coord(by)})` }, "fit-graph-status-pill");
				svgEl(pill, "circle", { r: 7 }, "fit-graph-status-bg");
				svgEl(pill, "text", { y: 0 }, "fit-graph-status-text").textContent = statusText;
			}
		}
		// Subtle new-file indicator dot (shown when `.is-new` is active on the node).
		if (node.kind === "item" || node.kind === "external") {
			svgEl(inner, "circle", { cx: coord(-r * 0.72), cy: coord(-r * 0.72), r: 4 }, "fit-graph-new-dot");
		}
		if (node.kind === "section" || node.kind === "item" || node.kind === "external") {
			svgEl(inner, "text", { y: r + LABEL_OFFSET }, "fit-graph-label").textContent = node.label;
		}
		return group;
	}

	private startDrag(event: PointerEvent, sim: SimNode, group: SVGGElement): void {
		// Keep the canvas from panning while a node is grabbed.
		event.stopPropagation();
		if (event.button !== 0) return;
		this.cancelZoomAnimation();
		this.suppressClick = false;
		const down = this.toWorld(event);
		this.drag = {
			id: sim.id,
			x: event.clientX,
			y: event.clientY,
			offsetX: sim.x - down.x,
			offsetY: sim.y - down.y,
			lastWorld: { x: sim.x, y: sim.y },
			lastMoveAt: performance.now(),
			vx: 0,
			vy: 0,
			moved: false,
			weights: null,
		};
		group.setPointerCapture(event.pointerId);
	}

	private moveDrag(event: PointerEvent, sim: SimNode, group: SVGGElement): void {
		const drag = this.drag;
		if (!drag || drag.id !== sim.id) return;
		if (!drag.moved) {
			if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_THRESHOLD) return;
			drag.moved = true;
			group.addClass("is-dragging");
			if (this.frozen) {
				this.clearFreezeInertiaTimer();
				const freeIds = oneHopFreeSet(sim.id, this.neighbours);
				this.activeFreeIds = freeIds;
				applyFreezeLocks(this.simNodes, freeIds);
				// In Freeze mode, only the interacted node + its 1st-level children may move.
				drag.weights = dragPropagationWeights(sim.id, this.neighbours, 0.5, 0.49);
				if (!this.activeSimNodeIds.has(sim.id)) this.rebuildActiveSimulation(FROZEN_DRAG_ALPHA_TARGET, true);
				this.simulation?.velocityDecay(FROZEN_VELOCITY_DECAY).alphaTarget(FROZEN_DRAG_ALPHA_TARGET).restart();
			} else {
				drag.weights = dragPropagationWeights(sim.id, this.neighbours);
				if (!this.activeSimNodeIds.has(sim.id)) this.rebuildActiveSimulation(DRAG_ALPHA_TARGET, true);
				this.simulation?.velocityDecay(DEFAULT_VELOCITY_DECAY).alphaTarget(DRAG_ALPHA_TARGET).restart();
			}
		}
		const point = this.toWorld(event);
		const nextX = point.x + drag.offsetX;
		const nextY = point.y + drag.offsetY;
		const dx = nextX - drag.lastWorld.x;
		const dy = nextY - drag.lastWorld.y;
		const now = performance.now();
		const dt = Math.max(8, Math.min(64, now - drag.lastMoveAt));
		drag.vx = drag.vx * 0.5 + ((dx / dt) * 16) * 0.5;
		drag.vy = drag.vy * 0.5 + ((dy / dt) * 16) * 0.5;
		drag.lastMoveAt = now;
		drag.lastWorld = { x: nextX, y: nextY };
		sim.fx = nextX;
		sim.fy = nextY;
		sim.x = nextX;
		sim.y = nextY;
		if (drag.weights && drag.weights.size > 0) {
			applyDragPropagation(this.simNodeById, drag.weights, dx, dy, this.activeSimNodeIds);
		}
		this.updatePositions();
	}

	private endDrag(event: PointerEvent, sim: SimNode, group: SVGGElement): void {
		const drag = this.drag;
		if (!drag || drag.id !== sim.id) return;
		this.drag = null;
		if (group.hasPointerCapture(event.pointerId)) group.releasePointerCapture(event.pointerId);
		if (!drag.moved) return;
		this.suppressClick = true;
		group.removeClass("is-dragging");
		if (this.frozen) {
			sim.fx = null;
			sim.fy = null;
			sim.frozenPin = false;
			const release = clampReleaseVelocity(drag.vx, drag.vy, 16);
			sim.vx = release.x;
			sim.vy = release.y;
			if (this.activeFreeIds) {
				for (const id of this.activeFreeIds) {
					if (id === sim.id) continue;
					const child = this.simNodeById.get(id);
					if (!child || child.frozenPin) continue;
					child.vx = (child.vx ?? 0) * 0.5 + release.x * 0.45;
					child.vy = (child.vy ?? 0) * 0.5 + release.y * 0.45;
				}
			}
			this.simulation?.velocityDecay(FROZEN_VELOCITY_DECAY).alphaTarget(0).alpha(FROZEN_RELEASE_ALPHA).restart();
			this.syncViewportCulling();
			this.scheduleFreezeInertiaStop(FREEZE_INERTIA_MS);
		} else {
			sim.fx = null;
			sim.fy = null;
			this.simulation?.alphaTarget(0);
			this.syncViewportCulling();
			this.scheduleSimRebind();
		}
		if (!group.matches(":hover")) this.setHover(null);
	}

	private nodeTooltip(node: GraphNode): string {
		if (node.kind === "section" && node.links?.hub === null && node.links.page === null && node.links.foundIn !== null) {
			return `${node.title} — double-click to jump to section in ${node.links.foundIn}`;
		}
		if (node.kind !== "item") return node.title;
		const rating = node.rating === null ? "unrated" : `rating ${node.rating}`;
		return `${node.title} - ${rating}, ${node.state ?? "not done"}`;
	}

	private select(node: GraphNode): void {
		const context = this.contextForNode(node);
		if (!context || context.subject === ALL_SUBJECTS_VALUE || node.kind !== "item" || !node.section || !node.address) return;
		this.selectedId = node.id;
		this.updateClasses();
		this.deps.onSelect({ ...context, section: node.section, address: node.address });
	}

	private async openNote(node: GraphNode): Promise<void> {
		const folder = this.folderForNode(node);
		if (!folder || !node.path) {
			new Notice("This item has no study note.");
			return;
		}
		const absolute = notePath(folder, node.path);
		if (this.deps.openNote) {
			await this.deps.openNote(absolute);
			return;
		}
		await openVaultNote(this.app, absolute);
	}

	/** Click: a section's hub, or where a resolved page was found; double click: the page or page-section anchor. */
	private async openSection(node: GraphNode, double: boolean): Promise<void> {
		const folder = this.folderForNode(node);
		if (!folder || !this.layout) return;
		const target = sectionTarget(node, new Map(this.layout.nodes.map((n) => [n.id, n])), double);
		if (target === null) {
			new Notice("This section has no note to open.");
			return;
		}
		const absolute = notePath(folder, target.path);
		if (this.deps.openNote) {
			await this.deps.openNote(absolute);
			return;
		}
		await openVaultNote(this.app, absolute, target);
	}

	private attachPanZoom(svg: SVGSVGElement): void {
		let drag: { x: number; y: number; tx: number; ty: number } | null = null;
		svg.addEventListener("pointerdown", (event) => {
			this.cancelZoomAnimation();
			this.closePopovers();
			drag = { x: event.clientX, y: event.clientY, tx: this.viewport.tx, ty: this.viewport.ty };
			svg.setPointerCapture(event.pointerId);
			svg.addClass("is-panning");
		});
		svg.addEventListener("pointermove", (event) => {
			if (!drag) return;
			this.fitPending = false;
			this.setViewport({
				scale: this.viewport.scale,
				tx: drag.tx + event.clientX - drag.x,
				ty: drag.ty + event.clientY - drag.y,
			});
		});
		const stop = (event: PointerEvent) => {
			drag = null;
			svg.removeClass("is-panning");
			if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
		};
		svg.addEventListener("pointerup", stop);
		svg.addEventListener("pointercancel", stop);
		svg.addEventListener(
			"wheel",
			(event) => {
				event.preventDefault();
				this.cancelZoomAnimation();
				const rect = svg.getBoundingClientRect();
				this.fitPending = false;
				const unit = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? 240 : 1;
				const clamped = Math.max(-WHEEL_DELTA_CLAMP, Math.min(WHEEL_DELTA_CLAMP, event.deltaY * unit));
				const factor = Math.exp(-clamped * WHEEL_ZOOM_SPEED);
				this.setViewport(zoomAt(this.viewport, factor, event.clientX - rect.left, event.clientY - rect.top));
			},
			{ passive: false },
		);
	}
}

async function openVaultNote(app: App, absolute: string, target: NoteTarget | null = null): Promise<void> {
	const adapter = app.vault.adapter;
	const base = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : "";
	const relative = toVaultPath(absolute, base);
	const file = app.vault.getAbstractFileByPath(relative);
	if (file instanceof TFile) {
		const line = target === null ? null : targetLine(await app.vault.cachedRead(file), target);
		await app.workspace.getLeaf(false).openFile(file, line === null ? undefined : { eState: { line } });
	} else {
		new Notice(`Note not found in the vault: ${relative}`);
	}
}

/** Open (or focus) the graph in a main-pane tab, optionally for a specific subject. */
export async function openGraph(plugin: Plugin, context?: GraphContext): Promise<void> {
	const { workspace } = plugin.app;
	let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_GRAPH)[0] ?? null;
	if (!leaf) {
		leaf = workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TYPE_GRAPH, active: true, state: context ? { ...context } : {} });
	} else if (context && leaf.view instanceof GraphView) {
		await leaf.view.setSubject(context);
	}
	await workspace.revealLeaf(leaf);
}

/** Scope every open study graph view to the given left-menu folder selection (and zoom to section if applicable). */
export async function focusGraphFolder(plugin: Plugin, target: FolderTarget, openIfClosed = false): Promise<void> {
	const { workspace } = plugin.app;
	let leaves = workspace.getLeavesOfType(VIEW_TYPE_GRAPH);
	if (leaves.length === 0) {
		if (!openIfClosed) return;
		const leaf = workspace.getLeaf("tab");
		const initialState =
			target.kind === "subject"
				? { semester: target.semester, subject: target.subject }
				: target.kind === "section"
					? { semester: target.semester, subject: target.subject, folder: target.relativeFolder }
					: {};
		await leaf.setViewState({ type: VIEW_TYPE_GRAPH, active: true, state: initialState });
		await workspace.revealLeaf(leaf);
		if (leaf.view instanceof GraphView && (target.kind === "outside" || target.kind === "ancestor")) {
			await leaf.view.focusFolder(target);
		}
		return;
	}
	for (const leaf of leaves) {
		if (leaf.view instanceof GraphView) await leaf.view.focusFolder(target);
	}
	if (openIfClosed && leaves[0]) await workspace.revealLeaf(leaves[0]);
}

/** Refresh every open graph (call after rate / done / add-subtask / import). */
export async function refreshGraphs(plugin: Plugin): Promise<void> {
	for (const leaf of plugin.app.workspace.getLeavesOfType(VIEW_TYPE_GRAPH)) {
		if (leaf.view instanceof GraphView) await leaf.view.refresh();
	}
}

export function register(plugin: Plugin, deps: GraphDeps): void {
	plugin.registerView(VIEW_TYPE_GRAPH, (leaf) => new GraphView(leaf, deps));
	plugin.addCommand({
		id: "open-study-graph",
		name: "Open study graph",
		callback: () => {
			void openGraph(plugin);
		},
	});
}
