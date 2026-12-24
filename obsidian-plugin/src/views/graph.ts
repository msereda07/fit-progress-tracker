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
import type { App, TAbstractFile } from "obsidian";
import { join } from "node:path";
import { linkDisplayTitle } from "../../../packages/core/src/shared/names";
import { SHARED_DIR, sharedAddress, sharedCode } from "../../../packages/core/src/storage/shared";
import { Backend, BackendError } from "../backend";
import type { ListItemsResult, ScanNodeResult } from "../contract";
import { type PageCounts, pagesText } from "../page-count";
import { formatBytes, progressText, remoteLinks, remotePath, remoteUrl } from "../shared-model";
import type { SharedMaterials } from "./shared";
import { openInObsidianBrowser } from "./browser";
import {
	DISPLAY_SLIDERS,
	FORCE_SLIDERS,
	GRAPH_SLIDERS,
	OBSIDIAN_GRAPH_DEFAULTS,
	TEXT_SLIDERS,
	activeSimulationSubset,
	applyDragPropagation,
	applyFreezeLocks,
	clampReleaseVelocity,
	clearFreezeLocks,
	createSimulation,
	dragPropagationWeights,
	edgeSegment,
	labelOpacity,
	maxCharsForTextWidth,
	neighbourMap,
	oneHopFreeSet,
	rebindSimulation,
	seedNodes,
} from "./graph-forces";
import type { GraphConfig, GraphSimulation, GraphSliderKey, Point, SimLink, SimNode } from "./graph-forces";
import {
	NODE_COLOR_PRESETS,
	RESET_COLOR_VALUE,
	type ResolvedNodeColor,
	affectedColorDescendantIds,
	countExplicitColorsInGraph,
	hasAnyColorEntryInGraph,
	inheritParentColorMap,
	isResetColorValue,
	nodeColorKey,
	normalizeHexColor,
	resetNodeColorMap,
	resolveNodeColors,
	resolveParentColor,
	setNodeColorMap,
} from "./graph-colors";
import {
	DEFAULT_BUDGET_HYSTERESIS,
	type CollapsedGraph,
	ancestorIds,
	collapseGraph,
} from "./graph-collapse";
import {
	type ListedSubject,
	type MapScope,
	type MapSubject,
	type SubjectData,
	SubjectStore,
	parseMapScope,
	sameSubject,
} from "./graph-data";
import { type FolderTarget, nodesForFolder } from "./graph-folder";
import {
	GROUP_PALETTE_SIZE,
	type GraphGroup,
	type GroupZoneGeometry,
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
	NODE_TYPES,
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
	boundsOfPositioned,
	buildGraphLayout,
	buildMultiSubjectGraphLayout,
	fitViewport,
	isEdgeInRect,
	isNodeInRect,
	matchesFilter,
	notePath,
	subjectGroupId,
	toVaultPath,
	viewportWorldRect,
	withPageEstimates,
	zoomAt,
	zoomPercent,
} from "./graph-layout";
import { placeSubjects } from "./graph-map";
import type { Selection } from "./inspector-model";

export const VIEW_TYPE_GRAPH = "fit-tracker-graph";

const SVG_NS = "http://www.w3.org/2000/svg";
const ALL_SUBJECTS_VALUE = "__all__";
/** Dropdown entry of a map that shows another choice than all subjects. */
const CHOSEN_SUBJECTS_VALUE = "__chosen__";
const SELECTION_RING_GAP = 8;
const SECTION_CORNER = 9;
const LABEL_OFFSET = 16;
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
const LOD_CHECK_DELAY_MS = 90;
const ZOOM_ANIM_MS = 220;
const SPAWN_ANIM_MS = 420;
const SECTION_ZOOM_PADDING = 48;
const PREVIEW_SECTION_MIN_LINKS = 2;
const PREVIEW_DISTANCE = 68;
const PREVIEW_FAN = 0.44;
const ZONE_TICK_STRIDE = 3;
const POS_EPSILON = 0.05;
/** A changed list file redraws the graph this much later, so a burst of writes is one redraw. */
const LIVE_DELAY_MS = 300;
/** A view gets its final size, and at a start also its styles, a moment after it opens: it is fitted again then. */
const OPENING_MS = 1000;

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
	/** Opens a web link in Obsidian's browser (with presaved auth when wired). Default: Obsidian Web Viewer or window.open. */
	openUrl?(url: string): void | Promise<void>;
	/** Page counts of documents; without them unrated documents all have one size. */
	pages?: PageCounts;
	/** The FIT Nextcloud share: files of any subject, also those that are not downloaded. */
	nextcloud?: Pick<SharedMaterials, "connected" | "load" | "withRemote" | "fetch" | "download"> & {
		/** Lets the user choose a subject of the share; null when nothing was chosen. */
		pick(semester: string | null): Promise<GraphContext | null>;
	};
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

/** Which subjects are on the map is not part of it: adding one or taking one off keeps the rest of the view. */
const scopeKeyOf = (map: MapScope): string => `map:${map.label}:${map.semesters.join(",")}`;
const singleKeyOf = ({ semester, subject }: MapSubject): string => `single:${semester}/${subject}`;

/** "ISS", or "ISS Nextcloud" for its shared materials. */
function chipText(subject: string): string {
	const owner = sharedCode(subject);
	return owner === null ? subject : `${owner} Nextcloud`;
}

/** The subject itself, also for its shared list. */
const ownerOf = ({ semester, subject }: MapSubject): MapSubject => ({ semester, subject: sharedCode(subject) ?? subject });

/** The subjects behind `lists`, each once. */
function ownersOf(lists: readonly MapSubject[]): MapSubject[] {
	const owners = lists.map(ownerOf);
	return owners.filter((s, i) => owners.findIndex((other) => sameSubject(other, s)) === i);
}

/** Main-pane study map: a viewport-culled force-directed graph scoped to the selected folder with subject grouping & freeze mode. */
export class GraphView extends ItemView {
	private readonly deps: GraphDeps;
	private readonly store: SubjectStore;
	private subjectRef: GraphContext | null = null;
	private multiScope: MapScope | null = null;
	private activeScopeKey = "";
	/** Subjects the legend offers. */
	private listed: ListedSubject[] = [];
	/** What is drawn now, one entry per subject. */
	private drawn: readonly SubjectData[] = [];
	/** Subjects that should be drawn and cannot be read now. */
	private unreadable: { name: string; message: string }[] = [];
	/** Codes of the shared lists that are drawn with the files that are only on the server. */
	private previews = new Set<string>();
	/** Such lists as they were drawn last: the same object while nothing changed. */
	private readonly previewData = new Map<string, { local: SubjectData | null; key: string; entry: SubjectData }>();
	/** The running download of everything that is not here yet. */
	private download: { text: string; cancel(): void } | null = null;
	/** The list of the subject; null on a map, where every node knows its own subject. */
	private data: ListItemsResult | null = null;
	/** Vault paths of the drawn lists, and of the folders where a list may come or go. */
	private watched: { lists: ReadonlySet<string>; semesters: readonly string[] } = { lists: new Set(), semesters: [] };
	private liveTimer: number | null = null;
	private counting: AbortController | null = null;
	private baseLayout: GraphLayout | null = null;
	private layout: GraphLayout | null = null;
	private active: GraphContext | null = null;
	private filter: GraphFilter = "all";
	private config: GraphConfig = { ...OBSIDIAN_GRAPH_DEFAULTS, nodeColors: {} };
	private resolvedColors = new Map<string, ResolvedNodeColor>();
	private pendingImportedColors = new Map<string, string>();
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
	private openedAt = 0;
	private focusedFolder: string | null = null;
	private pendingZoomFolder: string | null = null;
	private loading = 0;

	private frozen = false;
	private freezeInertiaTimer: number | null = null;
	private activeFreeIds: Set<string> | null = null;

	private groups: GraphGroup[] = [];
	private nodeGroup = new Map<string, string>();
	private isMultiSubject = false;
	private nodeRadii = new Map<string, number>();
	private zoneEls = new Map<string, { group: SVGGElement; path: SVGPathElement; label: SVGTextElement }>();
	private cachedZones: GroupZoneGeometry[] = [];
	private zonesDirty = true;
	private zoneTickCounter = 0;

	/** Hierarchical parent collapsing (LOD) state. */
	private autoExpandedIds = new Set<string>();
	private collapsedHiddenCount = 0;
	private manuallyExpandedIds = new Set<string>();
	private manuallyCollapsedIds = new Set<string>();
	private collapsedAbsorbedBy = new Map<string, string[]>();
	private collapsedAnchorPos = new Map<string, Point>();
	private representativeOf = new Map<string, string>();
	private descendantCounts = new Map<string, number>();
	private renderedNodeSig = new Map<string, string>();
	private lastNodePos = new Map<string, Point>();
	private lastEdgeState = new Map<string, { x1: number; y1: number; x2: number; y2: number; hidden: boolean }>();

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
	private lodCheckTimer: number | null = null;
	private zoomAnimFrame: number | null = null;
	private viewportFrame: number | null = null;
	private pendingViewportDeferRebind = false;
	private pendingViewportSkipLod = false;
	private positionFrame: number | null = null;
	private cachedCanvasSize: { width: number; height: number } = { width: 0, height: 0 };
	private readonly svgInstanceId = ++svgIdCounter;
	private readonly zoneGradPrefix = `fit-graph-zone-grad-${this.svgInstanceId}`;
	private readonly iconPrefix = `fit-graph-icon-${this.svgInstanceId}`;
	private settingsGroupsOpen: Record<"display" | "text" | "colors" | "forces", boolean> = {
		display: true,
		text: true,
		colors: true,
		forces: true,
	};

	private subtitleEl!: HTMLElement;
	private sharedButtonEl!: HTMLElement;
	private downloadButtonEl!: HTMLElement;
	private subjectLegendEl!: HTMLElement;
	private subjectChips = new Map<string, HTMLButtonElement>();
	private typesEl!: HTMLElement;
	private typeLegendKey = "";
	private statusEl!: HTMLElement;
	private subjectDropdown!: DropdownComponent;
	private freezeButtonEl!: HTMLButtonElement;
	private canvasEl!: HTMLElement;
	private settingsEl: HTMLElement | null = null;
	private helpEl: HTMLElement | null = null;
	private subjectsEl: HTMLElement | null = null;
	private colorPopoverEl: HTMLElement | null = null;
	private colorPopoverNodeId: string | null = null;
	private colorPopoverKeydown: ((event: KeyboardEvent) => void) | null = null;
	private svgEl: SVGSVGElement | null = null;
	private worldEl: SVGGElement | null = null;
	private zonesLayerEl: SVGGElement | null = null;
	private edgesLayerEl: SVGGElement | null = null;
	private nodesLayerEl: SVGGElement | null = null;
	private zoomLabelEl!: HTMLElement;
	private overlayEl!: HTMLElement;
	private resizeObserver: ResizeObserver | null = null;

	constructor(leaf: WorkspaceLeaf, deps: GraphDeps, store = new SubjectStore()) {
		super(leaf);
		this.deps = deps;
		this.store = store;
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
		return { ...(this.multiScope ?? this.subjectRef ?? {}) };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const next = state as Partial<GraphContext> | null;
		const map = parseMapScope(state);
		if (map) {
			this.multiScope = map;
			this.subjectRef = null;
			this.activeScopeKey = "";
			this.focusedFolder = null;
			this.pendingZoomFolder = null;
		} else if (next?.semester && next.subject) {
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
		const loaded: Partial<GraphConfig> = (await this.deps.graphConfig?.load()) ?? {};
		this.config = {
			...OBSIDIAN_GRAPH_DEFAULTS,
			...loaded,
			nodeColors: { ...(loaded.nodeColors ?? {}) },
		};
		this.buildShell();
		// The plugin, the CLI, a sync and an editor all change the same list files.
		const { vault } = this.app;
		this.registerEvent(vault.on("modify", (file) => this.onFileChanged(file, null)));
		this.registerEvent(vault.on("create", (file) => this.onFileChanged(file, "")));
		this.registerEvent(vault.on("delete", (file) => this.onFileChanged(file, "")));
		this.registerEvent(vault.on("rename", (file, oldPath) => this.onFileChanged(file, oldPath)));
		await this.refresh();
	}

	/** `oldPath` is null when the file only got other content. */
	private onFileChanged(file: TAbstractFile, oldPath: string | null): void {
		const mayBeList = (path: string): boolean =>
			path.endsWith(".toml") && this.watched.semesters.some((folder) => path.startsWith(`${folder}/`));
		// Any list can come or go, and any can be the repaired one while one is broken.
		const anyList = oldPath !== null || this.unreadable.length > 0;
		const relevant = this.watched.lists.has(file.path) || (anyList && (mayBeList(file.path) || mayBeList(oldPath ?? "")));
		if (!relevant || this.liveTimer !== null) return;
		this.liveTimer = window.setTimeout(() => {
			this.liveTimer = null;
			void this.refresh(true);
		}, LIVE_DELAY_MS);
	}

	async onClose(): Promise<void> {
		this.loading++; // nothing that is still being read is drawn any more
		this.counting?.abort();
		if (this.liveTimer !== null) window.clearTimeout(this.liveTimer);
		this.liveTimer = null;
		this.closePopovers();
		this.cancelZoomAnimation();
		this.cancelPendingFrames();
		this.cancelLodCheck();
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

	private cancelPendingFrames(): void {
		if (this.viewportFrame !== null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(this.viewportFrame);
		}
		this.viewportFrame = null;
		if (this.positionFrame !== null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(this.positionFrame);
		}
		this.positionFrame = null;
	}

	private clearFreezeInertiaTimer(): void {
		if (this.freezeInertiaTimer !== null) {
			window.clearTimeout(this.freezeInertiaTimer);
			this.freezeInertiaTimer = null;
		}
	}

	private cancelLodCheck(): void {
		if (this.lodCheckTimer !== null) {
			window.clearTimeout(this.lodCheckTimer);
			this.lodCheckTimer = null;
		}
	}

	private clearLodState(): void {
		this.cancelLodCheck();
		this.autoExpandedIds.clear();
		this.collapsedHiddenCount = 0;
		this.manuallyExpandedIds.clear();
		this.manuallyCollapsedIds.clear();
		this.collapsedAbsorbedBy.clear();
		this.collapsedAnchorPos.clear();
		this.representativeOf.clear();
		this.descendantCounts.clear();
		this.renderedNodeSig.clear();
	}

	private clearScanState(): void {
		this.scannedUrls.clear();
		this.scanningIds.clear();
		this.newNodeIds.clear();
		this.spawningIds.clear();
		this.knownManifestNodeIds.clear();
		this.clearSpawnTimer();
		this.clearLodState();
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
	async setMultiSubjects(scope: MapScope): Promise<void> {
		this.cancelZoomAnimation();
		this.multiScope = scope;
		this.subjectRef = null;
		this.focusedFolder = null;
		this.pendingZoomFolder = null;
		this.activeScopeKey = ""; // the same subjects again also start from a fresh, fitted map
		await this.refresh();
		this.app.workspace.requestSaveLayout();
	}

	/** The subjects drawn now: those of the map, or the single one. */
	private shownSubjects(): MapSubject[] {
		return this.multiScope?.subjects ?? (this.active ? [this.active] : []);
	}

	/** Puts a subject on the map or takes it off, with its shared materials. */
	private async toggleSubject({ semester, subject }: MapSubject): Promise<void> {
		const shown = this.shownSubjects();
		const rest = shown.filter((s) => !sameSubject(ownerOf(s), { semester, subject }));
		await this.show(rest.length < shown.length ? rest : [...shown, { semester, subject }]);
	}

	/** The shared lists of `subjects` that are not among them. */
	private sharedOf(subjects: readonly MapSubject[], listed: readonly ListedSubject[]): MapSubject[] {
		return listed
			.filter((entry) => sharedCode(entry.subject) !== null && !subjects.some((s) => sameSubject(s, entry)))
			.filter((entry) => subjects.some((s) => sameSubject(s, ownerOf(entry))))
			.map(({ semester, subject }) => ({ semester, subject }));
	}

	private sharedShown(): boolean {
		return this.shownSubjects().some((s) => sharedCode(s.subject) !== null);
	}

	/** Shows or hides the shared materials of the subjects on the graph. Remembered for the graphs opened later. */
	private async toggleShared(): Promise<void> {
		const shown = this.shownSubjects();
		const on = this.sharedShown();
		if (on) {
			const owners = ownersOf(shown).filter((s) => this.listed.some((entry) => sameSubject(entry, s)));
			if (owners.length === 0) return void new Notice("This semester has only the Nextcloud materials of this subject, so there is nothing else to show.");
			this.updateConfig({ showShared: false });
			return this.show(owners);
		}
		this.updateConfig({ showShared: true });
		const lists = this.sharedOf(shown, this.listed);
		if (lists.length > 0) return this.show([...shown, ...lists]);
		const [only, second] = ownersOf(shown);
		if (!this.deps.nextcloud?.connected() || only === undefined || second !== undefined) {
			new Notice("No Nextcloud materials are downloaded for the subjects on the graph. The search button next to this one shows what is on Nextcloud.");
			return;
		}
		// Nothing is here yet: show what there is on the server.
		if (await this.loadPreview(only.subject)) await this.show([...shown, { ...only, subject: sharedAddress(only.subject) }]);
	}

	/** Lets the user choose any subject of the share and shows its files, those that are not downloaded in gray. */
	private async openPreview(): Promise<void> {
		const chosen = await this.deps.nextcloud?.pick(this.active?.semester ?? null);
		if (chosen && (await this.loadPreview(sharedCode(chosen.subject)!))) await this.setSubject(chosen);
	}

	/** Asks the server for the files of a subject; false when that failed, which the user is told. */
	private async loadPreview(code: string): Promise<boolean> {
		const notice = new Notice(`Reading ${code} from Nextcloud\u2026`, 0);
		try {
			await this.deps.nextcloud!.load(code, true);
			this.previews.add(code);
			return true;
		} catch (error) {
			new Notice(`${code}: ${error instanceof Error ? error.message : String(error)}`);
			return false;
		} finally {
			notice.hide();
		}
	}

	/** Reads one list. A previewed one, or one that is not downloaded at all, comes with the files on the server. */
	private async readList(backend: Backend, subject: MapSubject, manifest: string | undefined): Promise<SubjectData> {
		const { nextcloud } = this.deps;
		const code = sharedCode(subject.subject);
		if (code === null || !nextcloud?.connected() || !(this.previews.has(code) || manifest === undefined)) {
			return this.store.read(backend, subject, manifest);
		}
		await nextcloud.load(code);
		const local = manifest === undefined ? null : await this.store.read(backend, subject, manifest);
		const data = nextcloud.withRemote(subject.semester, code, local?.data ?? null);
		const key = remoteLinks(data).map((link) => link.id).join("\n");
		const id = subjectGroupId(subject.semester, subject.subject);
		const known = this.previewData.get(id);
		if (known !== undefined && known.local === local && known.key === key) return known.entry;
		const entry: SubjectData = { links: [], linked: true, ...local, semester: subject.semester, subject: subject.subject, data };
		this.previewData.set(id, { local, key, entry });
		return entry;
	}

	private remoteFiles(): { subject: SubjectData; count: number; size: number }[] {
		return this.drawn
			.map((subject) => ({ subject, links: sharedCode(subject.subject) === null ? [] : remoteLinks(subject.data) }))
			.filter(({ links }) => links.length > 0)
			.map(({ subject, links }) => ({ subject, count: links.length, size: links.reduce((sum, link) => sum + (link.size ?? 0), 0) }));
	}

	/** The button for all gray Nextcloud files on the graph; while it runs, it shows the progress and stops it. */
	private renderDownload(): void {
		const files = this.remoteFiles();
		const count = files.reduce((sum, f) => sum + f.count, 0);
		this.downloadButtonEl.toggleClass("is-hidden", count === 0 && this.download === null);
		this.downloadButtonEl.setText(
			this.download !== null
				? `${this.download.text} \u00b7 Cancel`
				: `Download ${count} ${count === 1 ? "file" : "files"}, ${formatBytes(files.reduce((sum, f) => sum + f.size, 0))}`,
		);
	}

	private async downloadFiles(context: GraphContext, paths: string[]): Promise<void> {
		new Notice(`Downloading ${paths.length} ${paths.length === 1 ? "file" : "files"}\u2026`);
		try {
			await this.deps.nextcloud!.download(context.semester, context.subject, paths);
		} catch (error) {
			new Notice(`Download failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private async downloadAll(): Promise<void> {
		if (this.download !== null) return this.download.cancel();
		let stopped = false;
		for (const { subject } of this.remoteFiles()) {
			if (stopped) break;
			const code = sharedCode(subject.subject)!;
			const run = this.deps.nextcloud!.fetch(subject.semester, code, (event) => {
				if (this.download === null) return;
				this.download.text = progressText(event) ?? this.download.text;
				this.renderDownload();
			}, true);
			this.download = {
				text: `Starting ${code}`,
				cancel: () => {
					stopped = true;
					run.cancel();
				},
			};
			this.renderDownload();
			try {
				await run.done;
			} catch (error) {
				new Notice(stopped ? `${code}: stopped. Finished files are kept.` : `${code}: ${error instanceof Error ? error.message : String(error)}`);
				stopped = true;
			}
		}
		this.download = null;
		this.renderDownload();
	}

	/** Shows exactly these lists. In the graph of one subject this is also the way to a map. */
	private async show(subjects: MapSubject[]): Promise<void> {
		const before = this.shownSubjects();
		if (this.multiScope === null) this.becomeMap();
		this.multiScope = { ...this.multiScope!, subjects };
		const without = (some: readonly MapSubject[], others: readonly MapSubject[]): MapSubject[] =>
			some.filter((s) => !others.some((other) => sameSubject(s, other)));
		for (const gone of without(before, subjects)) {
			// It gets a free spot when it comes back; its old one may be taken by then.
			const prefix = `${subjectGroupId(gone.semester, gone.subject)}::`;
			for (const id of [...this.positions.keys()]) if (id.startsWith(prefix)) this.positions.delete(id);
			if (this.selectedId?.startsWith(prefix)) {
				this.selectedId = null;
				this.deps.onSubjectChange?.();
			}
		}
		this.renderSubjectLegend();
		this.app.workspace.requestSaveLayout();
		await this.refresh();
		// The zoom stays as it is, unless what was added is somewhere the user does not see.
		const { width, height } = this.canvasSize();
		const view = viewportWorldRect(this.viewport, width, height, 0);
		const outside = without(subjects, before).some(({ semester, subject }) => {
			const nodes = this.simNodes.filter((sim) => sim.node.subjectGroup === subjectGroupId(semester, subject));
			return nodes.length > 0 && !nodes.some((sim) => isNodeInRect(sim, sim.node.r, sim.node.kind, view, this.config.nodeSizeMultiplier));
		});
		if (outside) this.fit(true);
	}

	/** Turns the graph of one subject into a map of that subject; everything on it stays where it is. */
	private becomeMap(): void {
		const { semester, subject } = this.active!;
		const prefix = `${subjectGroupId(semester, subject)}::`;
		const renamed = (ids: ReadonlySet<string>): Set<string> => new Set([...ids].map((id) => prefix + id));
		this.syncCollapsedDescendantOffsets();
		this.collapsedAbsorbedBy.clear();
		this.collapsedAnchorPos.clear();
		this.positions = new Map([...this.positions].map(([id, at]) => [prefix + id, { x: at.x, y: at.y }]));
		this.newNodeIds = renamed(this.newNodeIds);
		this.knownManifestNodeIds = renamed(this.knownManifestNodeIds);
		this.manuallyExpandedIds = renamed(this.manuallyExpandedIds);
		this.manuallyCollapsedIds = renamed(this.manuallyCollapsedIds);
		this.autoExpandedIds = renamed(this.autoExpandedIds);
		for (const [url, scan] of this.scannedUrls) this.scannedUrls.set(url, { ...scan, anchorNodeId: prefix + scan.anchorNodeId });
		if (this.selectedId) this.selectedId = prefix + this.selectedId;
		this.closeColorPopover();
		this.clearCanvas(); // all node ids are new, so the next redraw is a full one
		this.simNodes = [];
		this.simNodeById = new Map();
		this.multiScope = { label: semester, semesters: [semester], subjects: [{ semester, subject }] };
		this.subjectRef = null;
		this.focusedFolder = null;
		this.pendingZoomFolder = null;
		this.activeScopeKey = scopeKeyOf(this.multiScope);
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
			this.drawn = [];
			this.renderDownload();
			this.unreadable = [];
			this.watched = { lists: new Set(), semesters: [] };
			this.baseLayout = null;
			this.layout = null;
			this.focusedFolder = null;
			this.pendingZoomFolder = null;
			this.clearScanState();
			this.subtitleEl.setText(target.folderPath || "Vault");
			this.listed = [];
			this.renderSubjectLegend();
			this.renderTypeLegend();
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
			await this.setMultiSubjects({
				label: target.folderPath || "All subjects",
				semesters: [...new Set(target.subjects.map((s) => s.semester))],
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
		if (node && !this.simNodeById.has(node.id) && this.layout && this.svgEl) {
			const byId = new Map(this.layout.nodes.map((n) => [n.id, n]));
			for (const ancId of ancestorIds(node.id, byId)) {
				this.manuallyExpandedIds.add(ancId);
				this.manuallyCollapsedIds.delete(ancId);
			}
			this.applyLodUpdate(true);
		}
		this.updateClasses();
	}

	private updateSubtitle(): void {
		if (this.multiScope) {
			const count = ownersOf(this.multiScope.subjects).length;
			const only = this.drawn[0]?.data.subject;
			if (count === 1 && only) {
				this.subtitleEl.setText(`${only.code} · ${only.title}`);
				return;
			}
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
					fullLabel: secTitle,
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
					const childType = nodeType(null, child.url, child.type);
					const childTitle = linkDisplayTitle({ title: child.title, url: child.url, type: childType });
					const childNode: GraphNode = {
						id: childId,
						kind: "external",
						label: truncateLabel(childTitle),
						fullLabel: childTitle,
						title: `${childTitle} — ${child.is_new ? "new file" : "discovered"} (click to scan, click again to import): ${child.url}`,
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
						type: childType,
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

	/**
	 * Re-read the lists that changed on disk and redraw, keeping zoom, filter, selection and node positions.
	 * `live`: a list file changed, so nothing is drawn again when the lists shown here did not.
	 */
	async refresh(live = false): Promise<void> {
		if (!this.canvasEl) return;
		const token = ++this.loading;
		try {
			const backend = this.deps.backend();
			let map = this.multiScope;
			let context = map ? null : (this.subjectRef ?? (await this.deps.context()));
			if (token !== this.loading) return;
			if (!map && !context) {
				this.showMessage("Select a subject folder in the left menu to see its study map.");
				return;
			}
			if (context?.folder && this.pendingZoomFolder === null && this.focusedFolder === null) {
				this.focusedFolder = context.folder;
				this.pendingZoomFolder = context.folder;
				this.fitPending = false;
			}
			const semesters = map ? map.semesters : [context!.semester];
			const failures: { name: string; error: unknown }[] = [];
			const [listed] = await Promise.all([
				// One broken list stops the listing of its semester. The subjects known before are drawn all the same.
				this.store.listed(backend, semesters).catch((error: unknown) => {
					failures.push({ name: "The subject list", error });
					return this.listed.filter((s) => semesters.includes(s.semester));
				}),
				this.deps.pages?.load(),
			]);
			if (token !== this.loading) return;
			// A graph that was opened for one folder stays with it.
			const shared = this.config.showShared && this.focusedFolder === null ? this.sharedOf(map?.subjects ?? [context!], listed) : [];
			if (shared.length > 0) {
				if (context && this.activeScopeKey === singleKeyOf(context)) this.becomeMap();
				const { semester, subject } = context ?? map!.subjects[0]!;
				map = this.multiScope ?? { label: semester, semesters: [semester], subjects: [{ semester, subject }] };
				map = this.multiScope = { ...map, subjects: [...map.subjects, ...shared] };
				this.subjectRef = context = null;
			}
			const manifestOf = (subject: MapSubject): string | undefined => listed.find((s) => sameSubject(s, subject))?.manifest;
			// A subject that is gone stays in the saved choice, and comes back with its folder.
			const wanted: MapSubject[] = map
				? map.subjects.filter((s) => manifestOf(s) !== undefined || this.previews.has(sharedCode(s.subject) ?? ""))
				: [context!];
			const loaded: SubjectData[] = [];
			await Promise.all(
				wanted.map(async (subject, i) => {
					try {
						loaded[i] = await this.readList(backend, subject, manifestOf(subject));
						if (loaded[i].error !== undefined) failures.push({ name: subject.subject, error: loaded[i].error });
					} catch (error) {
						failures.push({ name: subject.subject, error });
					}
				}),
			);
			if (token !== this.loading) return;
			const subjects = loaded.filter((s) => s !== undefined);
			this.unreadable = failures.map(({ name, error }) => ({ name, message: error instanceof Error ? error.message : String(error) }));
			this.watch(backend.root, semesters, subjects);
			if (subjects.length === 0 && failures.length > 0) throw failures[0]!.error;

			const scopeKey = map ? scopeKeyOf(map) : singleKeyOf(context!);
			const scopeChanged = this.activeScopeKey !== scopeKey;
			if (scopeChanged) {
				this.fitPending = this.pendingZoomFolder === null;
				this.selectedId = null;
				this.closeColorPopover();
				this.positions.clear();
				this.clearScanState();
				this.drawn = [];
				this.deps.onSubjectChange?.();
			}
			this.activeScopeKey = scopeKey;
			this.active = { semester: semesters[0]!, subject: map ? ALL_SUBJECTS_VALUE : context!.subject };
			const colorsOf = (): string => subjects.map((s) => this.colorOf(s)).join();
			const colors = colorsOf();
			this.listed = listed;
			this.renderSubjectDropdown();
			this.renderSubjectLegend();
			const same = subjects.length === this.drawn.length && subjects.every((s, i) => s === this.drawn[i]) && colors === colorsOf();
			if (live && same && this.svgEl) {
				this.renderStatus();
			} else {
				this.draw(subjects, scopeChanged || this.fitPending);
				void this.countPages();
			}
			void this.drawLinks(backend, subjects, token);
		} catch (error) {
			if (token !== this.loading) return;
			this.showError(error);
		}
	}

	private watch(root: string, semesters: readonly string[], subjects: readonly SubjectData[]): void {
		const { adapter } = this.app.vault;
		const base = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : "";
		this.watched = {
			lists: new Set(subjects.map((s) => toVaultPath(s.data.subject.manifest, base))),
			semesters: root ? [...semesters, SHARED_DIR].map((folder) => toVaultPath(join(root, folder), base)) : [],
		};
	}

	/** Adds the unfetched links of the notes when the CLI has found them; the graph is on screen by then. */
	private async drawLinks(backend: Backend, subjects: readonly SubjectData[], token: number): Promise<void> {
		// Obsidian opens a view and then gives it its state: the first subject may be replaced at once.
		await new Promise((resolve) => window.setTimeout(resolve));
		if (token !== this.loading) return;
		const linked = await Promise.all(subjects.map((s) => this.store.withLinks(backend, s)));
		if (token !== this.loading || !this.canvasEl) return;
		const news = linked.some((s, i) => s.links !== subjects[i]!.links);
		if (news) this.draw(linked, false);
		else this.drawn = linked;
	}

	/** Counts the pages of the files on the map in the background, and sizes unrated documents as the counts arrive. */
	private async countPages(): Promise<void> {
		const { pages } = this.deps;
		if (!pages) return;
		this.counting?.abort();
		const counting = new AbortController();
		this.counting = counting;
		const paths = (this.baseLayout?.nodes ?? []).flatMap((node) => this.filesOf(node));
		await pages.count(paths, counting.signal, (done) => {
			if (!this.baseLayout || !this.svgEl) return;
			this.baseLayout = withPageEstimates(this.baseLayout, this.pagesOf);
			this.layout = this.buildEffectiveLayout(this.baseLayout);
			// The nodes only change their size. Once all are counted they gently make room for each other.
			this.applyLodUpdate(true, undefined, undefined, done ? undefined : 0);
		});
	}

	private filesOf(node: GraphNode): string[] {
		const folder = this.folderForNode(node);
		return folder === null ? [] : (node.files ?? []).map((file) => notePath(folder, file));
	}

	private readonly pagesOf = (node: GraphNode): number | null => this.deps.pages?.total(this.filesOf(node)) ?? null;

	private colorOf(subject: MapSubject): number | undefined {
		return this.listed.find((entry) => sameSubject(entry, subject))?.color;
	}

	/** Draws `subjects`; nodes that were on the graph before stay where they are. */
	private draw(subjects: readonly SubjectData[], reset: boolean): void {
		const map = this.multiScope !== null;
		const before = this.drawn;
		this.drawn = subjects;
		this.data = map ? null : subjects[0]!.data;
		const layout = map
			? buildMultiSubjectGraphLayout(subjects.map((s) => ({ ...s, color: this.colorOf(s) })))
			: buildGraphLayout(subjects[0]!.data, subjects[0]!.links);
		this.baseLayout = withPageEstimates(layout, this.pagesOf);

		// New nodes of a subject that was here before grow out of their parent and are marked as new.
		const known = this.knownManifestNodeIds;
		const groupOf = (s: SubjectData): string | undefined => (map ? subjectGroupId(s.semester, s.subject) : undefined);
		const wereHere = new Set(this.baseLayout.nodes.filter((n) => n.kind === "course" && known.has(n.id)).map((n) => n.subjectGroup));
		const hadNoLinks = new Set(before.filter((s) => !s.linked).map(groupOf));
		const added = new Set<string>();
		for (const node of this.baseLayout.nodes) {
			if (known.has(node.id) || !wereHere.has(node.subjectGroup)) continue;
			added.add(node.id);
			// The links of the notes come a moment after the rest; the first time they are not news.
			const isNews = node.kind === "item" || (node.kind === "external" && !(node.reason === "external" && hadNoLinks.has(node.subjectGroup)));
			if (isNews) this.newNodeIds.add(node.id);
		}
		this.knownManifestNodeIds = new Set(this.baseLayout.nodes.map((n) => n.id));
		this.layout = this.buildEffectiveLayout(this.baseLayout);
		if (added.size > 0) this.markSpawning(added);

		const ids = new Set(this.layout.nodes.map((n) => n.id));
		for (const id of [...this.newNodeIds]) if (!ids.has(id)) this.newNodeIds.delete(id);
		if (this.selectedId && !ids.has(this.selectedId)) this.selectedId = null;
		if (this.colorPopoverNodeId && !ids.has(this.colorPopoverNodeId)) this.closeColorPopover();
		this.renderTypeLegend();
		this.updateSubtitle();
		this.renderDownload();
		if (ids.size === 0) {
			this.simNodes = [];
			this.simNodeById = new Map();
			this.groups = [];
			this.collapsedHiddenCount = 0;
			this.fitPending = true;
			this.showMessage("No subject on the map. Choose one in the legend below.");
			this.renderStatus();
			return;
		}
		if (reset || !this.simulation || !this.svgEl) this.renderGraph(added.size > 0 ? GROWTH_ALPHA : reset ? SETTLE_ALPHA : 0, added);
		else this.mergeLayoutLive(added);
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
			const semester = this.active?.semester;
			if (!semester || subject === CHOSEN_SUBJECTS_VALUE) return;
			if (subject === ALL_SUBJECTS_VALUE) {
				return this.setMultiSubjects({
					label: this.multiScope?.label ?? semester,
					semesters: this.multiScope?.semesters ?? [semester],
					subjects: this.ordinarySubjects().map((s) => ({ semester: s.semester, subject: s.subject })),
				});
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
		this.sharedButtonEl = toolbar.createEl("button", {
			cls: "fit-graph-subjects-button",
			attr: { type: "button", "aria-pressed": "false", title: "Show the shared materials downloaded from Nextcloud" },
		});
		setIcon(this.sharedButtonEl.createSpan({ cls: "fit-graph-subjects-button-icon" }), "cloud");
		this.sharedButtonEl.createSpan({ text: "Nextcloud" });
		this.sharedButtonEl.addEventListener("click", () => void this.toggleShared());
		if (this.deps.nextcloud) {
			const search = toolbar.createEl("button", {
				cls: "fit-graph-tool-button clickable-icon",
				attr: { type: "button", "aria-label": "Preview any subject on Nextcloud" },
			});
			setIcon(search, "search");
			search.addEventListener("click", () => void this.openPreview());
		}
		this.downloadButtonEl = toolbar.createEl("button", { cls: "fit-graph-subjects-button fit-graph-download is-hidden", attr: { type: "button" } });
		this.downloadButtonEl.addEventListener("click", () => void this.downloadAll());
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
		this.subjectLegendEl = footerLeft.createDiv({
			cls: "fit-graph-types fit-graph-subject-legend",
			attr: { role: "group", "aria-label": "Subjects on the map" },
		});
		this.subjectChips.clear();
		this.typesEl = footerLeft.createDiv({ cls: "fit-graph-types" });
		this.typeLegendKey = "";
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

		this.cachedCanvasSize = { width: 0, height: 0 };
		this.resizeObserver = new ResizeObserver(() => {
			this.refreshCanvasSize();
			if (!this.layout) return;
			const { width, height } = this.canvasSize();
			if (width === 0 || height === 0) return;
			if (this.pendingZoomFolder !== null) {
				const folder = this.pendingZoomFolder;
				this.pendingZoomFolder = null;
				this.zoomToFolder(folder, false);
			} else if (this.fitPending || Date.now() - this.openedAt < OPENING_MS) {
				this.fit(false);
			} else {
				this.syncViewportCulling();
				this.scheduleLodCheck();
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
			this.zonesDirty = true;
			this.updatePositions(true);
			this.syncViewportCulling();
		}, durationMs);
	}

	private renderStatus(): void {
		if (!this.statusEl) return;
		this.statusEl.empty();
		for (const { name, message } of this.unreadable) {
			this.statusEl.createSpan({ text: `${chipText(name)} cannot be read`, cls: "fit-graph-status-pill is-unreadable", attr: { title: message } });
		}
		if (this.frozen) {
			const pill = this.statusEl.createEl("button", {
				cls: "fit-graph-status-pill is-frozen",
				attr: { type: "button", title: "Click to unfreeze layout" },
			});
			setIcon(pill.createSpan({ cls: "fit-graph-status-icon" }), "snowflake");
			pill.createSpan({ text: "Frozen" });
			pill.addEventListener("click", () => this.toggleFreeze());
		}
		if (this.collapsedHiddenCount > 0) {
			const shown = this.nodeEls.size > 0 ? this.nodeEls.size : this.simNodes.length;
			const pill = this.statusEl.createEl("button", {
				cls: "fit-graph-status-pill is-collapsed",
				attr: {
					type: "button",
					title: `Keeping ~${this.config.maxVisibleNodes} max nodes on screen — click to adjust in Settings`,
				},
			});
			pill.createSpan({ text: `${shown} shown · ${this.collapsedHiddenCount} grouped` });
			pill.addEventListener("click", () => {
				if (!this.settingsEl) this.toggleSettings();
			});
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

	private closeColorPopover(): void {
		if (this.colorPopoverKeydown && typeof window !== "undefined") {
			window.removeEventListener("keydown", this.colorPopoverKeydown);
			this.colorPopoverKeydown = null;
		}
		this.colorPopoverEl?.remove();
		this.colorPopoverEl = null;
		this.colorPopoverNodeId = null;
	}

	private closePopovers(): void {
		this.settingsEl?.remove();
		this.settingsEl = null;
		this.helpEl?.remove();
		this.helpEl = null;
		this.subjectsEl?.remove();
		this.subjectsEl = null;
		this.closeColorPopover();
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
			let count = 0;
			for (const id of group.nodeIds) {
				const sim = this.simNodeById.get(id);
				if (sim) count += 1 + (sim.node.collapsedCount ?? 0);
			}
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
		const others = this.multiScope ? [] : this.ordinarySubjects().filter((s) => s.subject !== this.active?.subject);
		if (others.length > 0) {
			panel.createDiv({ text: "Other subjects", cls: "fit-graph-settings-heading" });
			const otherList = panel.createDiv({ cls: "fit-graph-subjects-list" });
			for (const { semester, subject, label } of others) {
				const btn = otherList.createEl("button", {
					cls: "fit-graph-subject-item is-other",
					attr: { type: "button", title: `Open ${subject} centered on screen` },
				});
				btn.createSpan({ cls: "fit-graph-subject-dot" });
				btn.createSpan({ text: label, cls: "fit-graph-subject-label" });
				btn.addEventListener("click", () => {
					this.closePopovers();
					void this.setSubject({ semester, subject });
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
		tips.createEl("li", { text: "Click a subject in the legend at the bottom to put it on the map or take it off. Nextcloud shows or hides their shared materials." });
		tips.createEl("li", { text: "~5 on a dashed node is an estimate from the number of pages. It does not count toward progress until you rate the item." });
		tips.createEl("li", {
			text: "Auto-collapse folds groups into proportionally larger parents to stay within Max nodes on screen (Settings); zoom in or click a +N parent to expand.",
		});
		tips.createEl("li", { text: "Click a gray node to scan depth-1 children (marks new files); click again to import." });
		tips.createEl("li", { text: "Ctrl/Cmd-click, middle-click, or right-click a node with a URL to open it in Obsidian's browser." });
		tips.createEl("li", { text: "Double-click a note or section hub to jump straight to that file or section." });
		tips.createEl("li", { text: "Click the snowflake button to freeze the graph; dragged nodes + 1st-level children keep brief inertia, then stop." });
		tips.createEl("li", { text: "Subject zones separate into distinct blobs — tune Subject separation in Settings." });
		tips.createEl("li", { text: "Right-click any node to set a custom color (uncolored children inherit it) or reset it." });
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

		const displayBody = this.settingsGroup(panel, "display", "Display");
		new Setting(displayBody).setName("Auto-collapse groups").addToggle((toggle) =>
			toggle.setValue(this.config.autoCollapseGroups).onChange((value) => {
				this.updateConfig({ autoCollapseGroups: value });
				this.renderSettings();
			}),
		);
		new Setting(displayBody).setName("Attachments").addToggle((toggle) =>
			toggle.setValue(this.config.showAttachments).onChange((value) => this.updateConfig({ showAttachments: value })),
		);
		for (const key of DISPLAY_SLIDERS) this.sliderSetting(displayBody, key);

		const textBody = this.settingsGroup(panel, "text", "Text");
		for (const key of TEXT_SLIDERS) this.sliderSetting(textBody, key);

		const colorsBody = this.settingsGroup(panel, "colors", "Colors");
		const inGraphColors = this.layout ? countExplicitColorsInGraph(this.layout.nodes, this.config.nodeColors, this.active) : 0;
		const hasInGraphEntries = this.layout ? hasAnyColorEntryInGraph(this.layout.nodes, this.config.nodeColors, this.active) : false;
		const totalSavedHexColors = Object.values(this.config.nodeColors).filter((v) => normalizeHexColor(v) !== null).length;
		new Setting(colorsBody)
			.setName("Node colors")
			.setDesc("Right-click any node to color it. Uncolored children inherit their parent's color.")
			.addButton((button) =>
				button
					.setButtonText(inGraphColors > 0 ? `Reset colors (${inGraphColors})` : "Reset colors")
					.setDisabled(!hasInGraphEntries)
					.onClick(() => this.resetCurrentGraphColors()),
			);
		if (totalSavedHexColors > inGraphColors) {
			new Setting(colorsBody).addButton((button) =>
				button
					.setButtonText(`Reset all subjects (${totalSavedHexColors})`)
					.onClick(() => this.resetAllSavedColors()),
			);
		}

		const forcesBody = this.settingsGroup(panel, "forces", "Forces");
		for (const key of FORCE_SLIDERS) this.sliderSetting(forcesBody, key);

		new Setting(panel).addButton((button) =>
			button
				.setButtonText("Use Obsidian graph settings")
				.setTooltip("Forget display/text/force changes made here and follow the vault's graph view settings")
				.onClick(() => void this.resetConfig()),
		);
	}

	private settingsGroup(parent: HTMLElement, id: "display" | "text" | "colors" | "forces", title: string): HTMLElement {
		const details = parent.createEl("details", { cls: "fit-graph-settings-group" });
		details.open = this.settingsGroupsOpen[id];
		details.addEventListener("toggle", () => {
			this.settingsGroupsOpen[id] = details.open;
		});
		const summary = details.createEl("summary", { cls: "fit-graph-settings-group-summary" });
		setIcon(summary.createSpan({ cls: "fit-graph-settings-group-chevron" }), "chevron-right");
		summary.createSpan({ text: title });
		return details.createDiv({ cls: "fit-graph-settings-group-body" });
	}

	private sliderLabel(key: GraphSliderKey, value: number): string {
		const { label } = GRAPH_SLIDERS[key];
		if (key === "maxVisibleNodes") return `${label} (${value})`;
		if (key === "maxTextWidth") return `${label} (${value}px)`;
		return label;
	}

	private sliderSetting(panel: HTMLElement, key: GraphSliderKey): void {
		const { min, max, step } = GRAPH_SLIDERS[key];
		const isBudgetSlider = key === "maxVisibleNodes";
		const setting = new Setting(panel).setName(this.sliderLabel(key, this.config[key]));
		if (isBudgetSlider && !this.config.autoCollapseGroups) setting.setDisabled(true);
		setting.addSlider((slider) => {
			slider
				.setLimits(min, max, step)
				.setValue(this.config[key])
				.setInstant(true)
				.setDynamicTooltip()
				.onChange((value) => {
					if (isBudgetSlider || key === "maxTextWidth") setting.setName(this.sliderLabel(key, value));
					const patch: Partial<GraphConfig> = {};
					patch[key] = value;
					this.updateConfig(patch);
				});
			if (isBudgetSlider && !this.config.autoCollapseGroups) slider.setDisabled(true);
		});
	}

	private formattedLabel(node: GraphNode): string {
		return truncateLabel(node.fullLabel ?? node.label, maxCharsForTextWidth(this.config.maxTextWidth));
	}

	private updateLabelWidths(): void {
		for (const [id, el] of this.nodeEls) {
			const sim = this.simNodeById.get(id);
			if (!sim) continue;
			const labelEl = el.querySelector?.(".fit-graph-label");
			if (labelEl) labelEl.textContent = this.formattedLabel(sim.node);
		}
		this.syncViewportCulling();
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
		const savedColors = { ...this.config.nodeColors };
		try {
			const resetBase = this.deps.graphConfig
				? { ...OBSIDIAN_GRAPH_DEFAULTS, ...(await this.deps.graphConfig.reset()) }
				: { ...OBSIDIAN_GRAPH_DEFAULTS };
			this.config = { ...resetBase, nodeColors: savedColors };
		} catch (error) {
			new Notice(`Could not reset graph settings: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		if (Object.keys(savedColors).length > 0) this.scheduleSave();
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
			config.nodeSizeMultiplier !== before.nodeSizeMultiplier;
		if (redraw) {
			this.renderGraph(this.frozen ? 0 : REHEAT_ALPHA);
			return;
		}
		if (config.maxTextWidth !== before.maxTextWidth) {
			this.updateLabelWidths();
		}
		if (config.autoCollapseGroups !== before.autoCollapseGroups || config.maxVisibleNodes !== before.maxVisibleNodes) {
			this.manuallyExpandedIds.clear();
			this.manuallyCollapsedIds.clear();
			this.autoExpandedIds.clear();
			this.applyLodUpdate(true, undefined, 0);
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
			await this.deps.graphConfig?.save({ ...this.config, nodeColors: { ...this.config.nodeColors } });
		} catch (error) {
			new Notice(`Could not save graph settings: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Recomputes effective node colors (including parent-to-child inheritance) over the full layout. */
	private refreshResolvedColors(): void {
		const nodes = this.layout?.nodes ?? [];
		if (this.pendingImportedColors.size > 0 && nodes.length > 0) {
			let transferred = false;
			const nextColors = { ...this.config.nodeColors };
			for (const node of nodes) {
				if (node.kind !== "item" || !node.url) continue;
				const pending = this.pendingImportedColors.get(node.url);
				if (!pending) continue;
				const key = nodeColorKey(node, this.active);
				if (!(key in nextColors)) {
					nextColors[key] = pending;
					transferred = true;
				}
				this.pendingImportedColors.delete(node.url);
			}
			if (transferred) {
				this.config = { ...this.config, nodeColors: nextColors };
				this.scheduleSave();
			}
		}
		this.resolvedColors = resolveNodeColors(nodes, this.config.nodeColors, this.active);
	}

	private applyNodeColorToEl(el: SVGGElement, nodeId: string): void {
		const resolved = this.resolvedColors.get(nodeId);
		if (resolved) {
			el.addClass("has-custom-color");
			el.toggleClass("is-inherited-color", !resolved.explicit);
			el.style?.setProperty?.("--fit-node-color", resolved.color);
			el.style?.setProperty?.("--fit-node-ink", resolved.ink);
		} else {
			el.removeClass("has-custom-color", "is-inherited-color");
			el.style?.removeProperty?.("--fit-node-color");
			el.style?.removeProperty?.("--fit-node-ink");
		}
	}

	private applyColorsToDom(): void {
		this.refreshResolvedColors();
		for (const [id, el] of this.nodeEls) {
			this.applyNodeColorToEl(el, id);
		}
		if (this.settingsEl) this.renderSettings();
		if (this.colorPopoverEl && this.colorPopoverNodeId) {
			const node = this.layout?.nodes.find((n) => n.id === this.colorPopoverNodeId);
			if (node) this.renderColorPopover(node);
			else this.closeColorPopover();
		}
	}

	private colorMapsEqual(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
		const aKeys = Object.keys(a);
		if (aKeys.length !== Object.keys(b).length) return false;
		for (const key of aKeys) {
			if (a[key] !== b[key]) return false;
		}
		return true;
	}

	private affectedChildrenCount(node: GraphNode): number {
		const nodes = this.visibleNodes();
		return affectedColorDescendantIds(node.id, nodes, this.config.nodeColors, this.active).length;
	}

	private affectedSuffix(count: number): string {
		if (count <= 0) return "";
		return count === 1 ? " (+1 child)" : ` (+${count} children)`;
	}

	/** Assigns an explicit hex color to `node`; uncolored descendants automatically inherit it. */
	private setNodeColor(node: GraphNode, rawHex: string): void {
		const nodes = this.layout?.nodes ?? [node];
		const next = setNodeColorMap(node.id, rawHex, nodes, this.config.nodeColors, this.active);
		if (this.colorMapsEqual(this.config.nodeColors, next)) return;
		this.config = { ...this.config, nodeColors: next };
		this.scheduleSave();
		this.applyColorsToDom();
	}

	/** Resets color to default for `node` and all children/descendants it affected, preserving children with their own explicit color. */
	private resetNodeColor(node: GraphNode): void {
		const nodes = this.layout?.nodes ?? [node];
		const next = resetNodeColorMap(node.id, nodes, this.config.nodeColors, this.active);
		if (this.colorMapsEqual(this.config.nodeColors, next)) return;
		this.config = { ...this.config, nodeColors: next };
		this.scheduleSave();
		this.applyColorsToDom();
	}

	/** Clears `node`'s own override so it (and its uncolored descendants) inherit its parent's color again. */
	private inheritParentColor(node: GraphNode): void {
		const nodes = this.layout?.nodes ?? [node];
		const next = inheritParentColorMap(node.id, nodes, this.config.nodeColors, this.active);
		if (this.colorMapsEqual(this.config.nodeColors, next)) return;
		this.config = { ...this.config, nodeColors: next };
		this.scheduleSave();
		this.applyColorsToDom();
	}

	/** Clears every custom node color in the currently loaded graph. */
	private resetCurrentGraphColors(): void {
		if (!this.layout) return;
		const next = { ...this.config.nodeColors };
		let changed = false;
		for (const node of this.layout.nodes) {
			const key = nodeColorKey(node, this.active);
			if (key in next) {
				delete next[key];
				changed = true;
			}
		}
		if (!changed) return;
		this.config = { ...this.config, nodeColors: next };
		this.scheduleSave();
		this.applyColorsToDom();
	}

	/** Clears all saved custom node colors across every subject. */
	private resetAllSavedColors(): void {
		if (Object.keys(this.config.nodeColors).length === 0) return;
		this.config = { ...this.config, nodeColors: {} };
		this.scheduleSave();
		this.applyColorsToDom();
	}

	private openColorPopover(node: GraphNode, event?: MouseEvent): void {
		this.closePopovers();
		const { width, height } = this.canvasSize();
		const rect = this.canvasEl.getBoundingClientRect?.();
		const popW = 248;
		const popH = 260;
		let left = Math.max(12, width - popW - 12);
		let top = 48;
		if (event && rect) {
			left = Math.max(12, Math.min(Math.max(12, width - popW - 12), event.clientX - rect.left + 8));
			top = Math.max(12, Math.min(Math.max(12, height - popH - 12), event.clientY - rect.top + 8));
		}
		this.colorPopoverNodeId = node.id;
		const panel = this.canvasEl.createDiv({ cls: "fit-graph-popover fit-graph-color-popover" });
		panel.style.setProperty("left", `${Math.round(left)}px`);
		panel.style.setProperty("top", `${Math.round(top)}px`);
		panel.style.setProperty("right", "auto");
		panel.addEventListener("pointerdown", (e) => e.stopPropagation());
		panel.addEventListener("wheel", (e) => e.stopPropagation());
		this.colorPopoverEl = panel;
		if (typeof window !== "undefined") {
			this.colorPopoverKeydown = (e: KeyboardEvent) => {
				if (e.key === "Escape") this.closeColorPopover();
			};
			window.addEventListener("keydown", this.colorPopoverKeydown);
		}
		this.renderColorPopover(node);
	}

	private renderColorPopover(node: GraphNode): void {
		const panel = this.colorPopoverEl;
		if (!panel) return;
		panel.empty();

		const resolved = this.resolvedColors.get(node.id) ?? null;
		const key = nodeColorKey(node, this.active);
		const rawEntry = this.config.nodeColors[key];
		const hasResetOverride = isResetColorValue(rawEntry);
		const affectedCount = this.affectedChildrenCount(node);
		const parentColor = this.layout ? resolveParentColor(node.id, this.layout.nodes, this.config.nodeColors, this.active) : null;

		const header = panel.createDiv({ cls: "fit-graph-color-header" });
		const titleText = node.fullLabel ?? node.label ?? node.title;
		header.createSpan({ text: truncateLabel(titleText, 24), cls: "fit-graph-color-title", attr: { title: titleText } });
		const closeBtn = header.createEl("button", {
			cls: "clickable-icon fit-graph-color-close",
			attr: { type: "button", "aria-label": "Close color picker" },
		});
		setIcon(closeBtn, "x");
		closeBtn.addEventListener("click", () => this.closeColorPopover());

		const statusRow = panel.createDiv({ cls: "fit-graph-color-status" });
		if (resolved) {
			const dot = statusRow.createSpan({ cls: "fit-graph-color-status-dot" });
			dot.style.setProperty("background", resolved.color);
			const baseStatus = resolved.explicit
				? `Own color · ${resolved.color}`
				: `Inherited from ${truncateLabel(resolved.sourceLabel ?? "parent", 18)}`;
			statusRow.createSpan({
				text: `${baseStatus}${this.affectedSuffix(affectedCount)}`,
			});
		} else if (hasResetOverride && parentColor) {
			statusRow.createSpan({
				text: `Default color (detached from ${truncateLabel(parentColor.parentLabel, 14)})`,
			});
		} else {
			statusRow.createSpan({ text: "Default color" });
		}

		const grid = panel.createDiv({ cls: "fit-graph-color-swatches" });
		for (const preset of NODE_COLOR_PRESETS) {
			const isActive = resolved?.color === preset.hex;
			const swatch = grid.createEl("button", {
				cls: `fit-graph-color-swatch${isActive ? " is-active" : ""}`,
				attr: {
					type: "button",
					"aria-label": preset.name,
					"aria-pressed": String(isActive),
					title: preset.name,
				},
			});
			swatch.style.setProperty("background", preset.hex);
			swatch.addEventListener("click", () => this.setNodeColor(node, preset.hex));
		}

		const customRow = panel.createDiv({ cls: "fit-graph-color-custom" });
		const label = customRow.createEl("label", { cls: "fit-graph-color-custom-label" });
		label.createSpan({ text: "Custom" });
		const input = label.createEl("input", {
			type: "color",
			cls: "fit-graph-color-input",
			attr: { "aria-label": "Custom node color" },
		});
		input.value = resolved?.color ?? NODE_COLOR_PRESETS[6]!.hex;
		const hexText = customRow.createSpan({ text: input.value, cls: "fit-graph-color-hex" });
		input.addEventListener("input", () => {
			hexText.setText(input.value);
			this.setNodeColor(node, input.value);
		});

		panel.createDiv({
			text: "Uncolored children inherit this color. Reset clears this node and any children it colored.",
			cls: "fit-graph-color-hint",
		});

		const actions = panel.createDiv({ cls: "fit-graph-color-actions" });
		const resetBtn = actions.createEl("button", {
			cls: "fit-graph-color-reset",
			attr: {
				type: "button",
				"aria-label": "Reset node color",
				title:
					affectedCount > 0
						? `Reset color for this node and ${affectedCount} affected ${affectedCount === 1 ? "child" : "children"} (keeps children with their own color)`
						: "Reset node color to default",
			},
		});
		setIcon(resetBtn.createSpan({ cls: "fit-graph-color-reset-icon" }), "rotate-ccw");
		resetBtn.createSpan({ text: `Reset${this.affectedSuffix(affectedCount)}` });
		resetBtn.disabled = resolved === null;
		resetBtn.addEventListener("click", () => this.resetNodeColor(node));

		if (parentColor && (resolved?.explicit || hasResetOverride)) {
			const inheritBtn = actions.createEl("button", {
				cls: "fit-graph-color-reset",
				attr: { type: "button", "aria-label": "Use parent color" },
			});
			inheritBtn.createSpan({ text: "Use parent color" });
			inheritBtn.addEventListener("click", () => this.inheritParentColor(node));
		}
	}

	private refreshCanvasSize(): void {
		if (!this.canvasEl) return;
		this.cachedCanvasSize = { width: this.canvasEl.clientWidth, height: this.canvasEl.clientHeight };
	}

	private canvasSize(): { width: number; height: number } {
		if (this.cachedCanvasSize.width === 0 || this.cachedCanvasSize.height === 0) {
			this.refreshCanvasSize();
		}
		return this.cachedCanvasSize;
	}

	private visibleNodes(): GraphNode[] {
		const hidden = new Set(this.config.hiddenTypes);
		return (this.layout?.nodes ?? []).filter(
			(n) => (this.config.showAttachments || n.kind !== "attachment") && (n.type === undefined || !hidden.has(n.type)),
		);
	}

	/** The subjects "All subjects" stands for: every one of the legend, without the shared lists. */
	private ordinarySubjects(): ListedSubject[] {
		return this.listed.filter((s) => sharedCode(s.subject) === null);
	}

	private renderSubjectDropdown(): void {
		const all = this.ordinarySubjects();
		const chosen = this.multiScope ? ownersOf(this.multiScope.subjects) : null;
		const only = chosen === null ? this.active! : chosen.length === 1 && chosen[0]!.semester === this.active?.semester ? chosen[0]! : null;
		const isAll = chosen !== null && chosen.length === all.length && all.every((s) => chosen.some((c) => sameSubject(c, s)));
		this.subjectDropdown.selectEl.empty();
		if (only === null && !isAll) this.subjectDropdown.addOption(CHOSEN_SUBJECTS_VALUE, `Chosen subjects (${chosen!.length})`);
		if (all.length >= 2) this.subjectDropdown.addOption(ALL_SUBJECTS_VALUE, `All subjects (${all.length})`);
		for (const { semester, subject, label } of this.listed) {
			if (semester === this.active?.semester) this.subjectDropdown.addOption(subject, label);
		}
		if (only !== null && !this.listed.some((s) => sameSubject(s, only))) this.subjectDropdown.addOption(only.subject, chipText(only.subject));
		const value = only !== null ? only.subject : isAll ? ALL_SUBJECTS_VALUE : CHOSEN_SUBJECTS_VALUE;
		this.subjectDropdown.setValue(value).setDisabled(this.listed.length === 0);
	}

	/** One chip per subject of the semester, in its zone color. A pressed one is on the map. */
	private renderSubjectLegend(): void {
		const keyOf = (s: MapSubject): string => `${s.semester}/${s.subject}`;
		const entries = this.ordinarySubjects();
		const wanted = entries.map((s) => `${keyOf(s)}:${s.label}:${s.color}`);
		// Kept while the subjects are the same, so a click or a live update does not take the keyboard focus away.
		if (wanted.join("\n") !== [...this.subjectChips.keys()].join("\n")) {
			this.subjectLegendEl.empty();
			this.subjectChips.clear();
			const semesters = new Set(entries.map((s) => s.semester));
			let last = "";
			entries.forEach((entry, i) => {
				if (semesters.size > 1 && entry.semester !== last) {
					this.subjectLegendEl.createSpan({ text: entry.semester, cls: "fit-graph-legend-semester" });
				}
				last = entry.semester;
				const chip = this.subjectLegendEl.createEl("button", {
					cls: `fit-graph-type-chip is-color-${entry.color % GROUP_PALETTE_SIZE}`,
					attr: { type: "button", "aria-label": semesters.size > 1 ? `${entry.label}, ${entry.semester}` : entry.label },
				});
				chip.createSpan({ cls: "fit-graph-subject-dot" });
				chip.createSpan({ text: chipText(entry.subject) });
				chip.addEventListener("click", () => void this.toggleSubject(entry));
				this.subjectChips.set(wanted[i]!, chip);
			});
		}
		const shown = ownersOf(this.shownSubjects());
		const shared = this.sharedShown();
		this.sharedButtonEl.setAttr("aria-pressed", String(shared));
		this.sharedButtonEl.toggleClass("is-active", shared);
		[...this.subjectChips.values()].forEach((chip, i) => {
			const on = shown.some((s) => sameSubject(s, entries[i]!));
			chip.setAttr("aria-pressed", String(on));
			chip.toggleClass("is-hidden", !on);
		});
	}

	/** One chip per node type present in the subject; clicking one hides or shows that type (saved with the graph settings). */
	private renderTypeLegend(): void {
		const present = new Set((this.layout?.nodes ?? []).flatMap((n) => (n.type === undefined ? [] : [n.type])));
		const hidden = new Set(this.config.hiddenTypes);
		const key = `${[...present].sort().join(",")}:${[...hidden].join(",")}`;
		if (key === this.typeLegendKey) return;
		this.typeLegendKey = key;
		this.typesEl.empty();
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

	/** The web page of a node; a file on Nextcloud has none. */
	private nodeUrl(node: GraphNode): string | null {
		const url = node.url ?? node.links?.url ?? null;
		return url === null || remotePath(url) !== null ? null : url;
	}

	private openUrl(url: string): void {
		if (this.deps.openUrl) void this.deps.openUrl(url);
		else void openInObsidianBrowser(this.app, url);
	}

	private openExternal(node: GraphNode): void {
		const url = this.nodeUrl(node);
		if (url === null) return;
		this.openUrl(url);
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
		if (this.deps.scanNode && remotePath(node.url) === null && !this.scannedUrls.has(node.url) && !this.scanningIds.has(node.id)) {
			void this.scanNodePreview(node);
		}
	}

	/** Read-only depth-1 scan of `node.url`: merges newly discovered children & sections with smooth parent-outward growth. */
	private async scanNodePreview(node: GraphNode): Promise<void> {
		const context = this.contextForNode(node);
		const url = node.url;
		if (!context || context.subject === ALL_SUBJECTS_VALUE || !url || !this.deps.scanNode || this.scanningIds.has(node.id)) return;
		const scope = this.activeScopeKey;
		this.scanningIds.add(node.id);
		this.updateClasses();
		this.renderStatus();
		try {
			const result = await this.deps.scanNode(context, url);
			if (scope !== this.activeScopeKey || !this.baseLayout) return;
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

	/** All that is drawn of a node or used by its event handlers, so an element is replaced when any of it changes. */
	private nodeSignature(node: GraphNode): string {
		const isNew = node.isNew || this.newNodeIds.has(node.id) ? 1 : 0;
		const drawn = `${node.r.toFixed(2)}:${node.collapsedCount ?? 0}:${node.kind}:${node.tone}:${node.state ?? ""}:${node.rating ?? ""}:${node.pages ?? ""}:${node.preview ? 1 : 0}:${node.gray ? 1 : 0}:${isNew}`;
		const used = `${node.title}:${node.address}:${node.itemId}:${node.linkId}:${node.parentItemId}:${node.path}:${node.url}:${node.links ? JSON.stringify(node.links) : ""}`;
		return `${drawn}:${used}`;
	}

	/** Translates cached positions of hidden descendants to match any movement of their collapsed parent. */
	private syncCollapsedDescendantOffsets(): void {
		for (const [parentId, descIds] of this.collapsedAbsorbedBy) {
			const sim = this.simNodeById.get(parentId);
			const anchor = this.collapsedAnchorPos.get(parentId);
			if (!sim || !anchor) continue;
			const dx = sim.x - anchor.x;
			const dy = sim.y - anchor.y;
			if (Math.abs(dx) < POS_EPSILON && Math.abs(dy) < POS_EPSILON) continue;
			for (const descId of descIds) {
				const pos = this.positions.get(descId);
				if (pos) this.positions.set(descId, { x: pos.x + dx, y: pos.y + dy });
			}
			this.collapsedAnchorPos.set(parentId, { x: sim.x, y: sim.y });
		}
	}

	private countHiddenNodes(absorbedBy: ReadonlyMap<string, string[]>): number {
		let total = 0;
		for (const desc of absorbedBy.values()) total += desc.length;
		return total;
	}

	private buildLodView(
		visible: readonly GraphNode[],
		layoutEdges: readonly GraphEdge[],
		hysteresisRatio = DEFAULT_BUDGET_HYSTERESIS,
		/** All of `visible` is going to be on screen, whatever the viewport is now. */
		fitted = false,
	): CollapsedGraph {
		const visibleIds = new Set(visible.map((n) => n.id));
		const visibleEdges = layoutEdges.filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to));
		const { width, height } = this.canvasSize();
		const viewportRect =
			!fitted && width > 0 && height > 0 ? viewportWorldRect(this.viewport, width, height, VIEWPORT_DOM_MARGIN_PX) : null;
		return collapseGraph(visible, visibleEdges, {
			maxVisibleNodes: this.config.autoCollapseGroups ? this.config.maxVisibleNodes : undefined,
			viewportRect,
			positions: this.positions,
			previouslyExpandedIds: this.autoExpandedIds,
			hysteresisRatio,
			nodeSizeMultiplier: this.config.nodeSizeMultiplier,
			expandedIds: this.manuallyExpandedIds,
			collapsedIds: this.manuallyCollapsedIds,
		});
	}

	/**
	 * Gives subjects that have no place on the graph yet a settled shape and a free spot. What is already there does not
	 * move. Hidden nodes stay without a position: they grow out of their parent when it opens.
	 */
	private placeNewSubjects(visible: readonly GraphNode[], near?: Point): Set<string> {
		const layout = this.layout!;
		const placed = new Set(visible.filter((n) => this.positions.has(n.id)).map((n) => n.subjectGroup));
		const fresh = visible.filter((n) => !placed.has(n.subjectGroup));
		if (fresh.length === 0) return new Set();
		const lod = this.buildLodView(fresh, layout.edges, 0, true);
		for (const id of lod.expandedParentIds) this.autoExpandedIds.add(id);
		const there = this.buildLodView(visible.filter((n) => placed.has(n.subjectGroup)), layout.edges).nodes.filter((n) => this.positions.has(n.id));
		const spots = placeSubjects(layout, [...there, ...lod.nodes], lod.edges, this.positions, this.config, near);
		for (const [id, at] of spots) this.positions.set(id, at);
		return new Set(spots.keys());
	}

	/** Carry over live positions by URL so a gray link promoted to an imported item stays right in place. */
	private carryPositionsByUrl(): void {
		const key = (node: GraphNode): string => `${node.subjectGroup ?? ""} ${node.url}`;
		const posByUrl = new Map<string, Point>();
		for (const sim of this.simNodes) {
			if (sim.node.url) posByUrl.set(key(sim.node), { x: sim.x, y: sim.y });
		}
		for (const node of this.layout!.nodes) {
			if (this.positions.has(node.id)) continue;
			// A shared file has no address of its own once it is here.
			const url = node.url ?? (node.path === null ? undefined : remoteUrl(node.path));
			const at = url === undefined ? undefined : posByUrl.get(key({ ...node, url }));
			if (at) this.positions.set(node.id, at);
		}
	}

	/** Marks all ancestors of `ids` as manually expanded so those target nodes become directly visible. */
	private expandAncestorsOf(ids: Iterable<string>): boolean {
		const layout = this.layout;
		if (!layout) return false;
		const byId = new Map(layout.nodes.map((n) => [n.id, n]));
		let changed = false;
		for (const id of ids) {
			for (const anc of ancestorIds(id, byId)) {
				if (this.manuallyCollapsedIds.delete(anc)) changed = true;
				if (!this.manuallyExpandedIds.has(anc)) {
					this.manuallyExpandedIds.add(anc);
					changed = true;
				}
			}
		}
		return changed;
	}

	/** Incrementally applies hierarchical parent collapse/expand changes without recreating the whole SVG. */
	private applyLodUpdate(
		force = false,
		spawnIds?: ReadonlySet<string>,
		hysteresisRatio = DEFAULT_BUDGET_HYSTERESIS,
		/** When given, nodes that have their place keep it: the layout wakes up only for new ones, and this far for other sizes. */
		resizeAlpha?: number,
	): void {
		const layout = this.layout;
		if (!layout) return;
		if (!this.simulation || !this.svgEl) {
			this.renderGraph(GROWTH_ALPHA, spawnIds);
			return;
		}
		this.syncCollapsedDescendantOffsets();

		const visible = this.visibleNodes();
		const collapsed = this.buildLodView(visible, layout.edges, hysteresisRatio);

		if (!force && (!spawnIds || spawnIds.size === 0) && collapsed.nodes.length === this.simNodes.length) {
			let same = true;
			for (const n of collapsed.nodes) {
				const existing = this.simNodeById.get(n.id);
				if (!existing || existing.node.collapsedCount !== n.collapsedCount || existing.node.r !== n.r) {
					same = false;
					break;
				}
			}
			if (same) {
				this.autoExpandedIds = collapsed.expandedParentIds;
				return;
			}
		}

		const addedIds = new Set<string>();
		for (const n of collapsed.nodes) {
			if (!this.simNodeById.has(n.id)) addedIds.add(n.id);
		}
		const spawnSet = new Set<string>(addedIds);
		if (spawnIds) {
			for (const id of spawnIds) spawnSet.add(id);
		}

		const grows = (spawnIds?.size ?? 0) > 0 || collapsed.nodes.some((n) => !this.positions.has(n.id));
		const resized = collapsed.nodes.some((n) => (this.simNodeById.get(n.id)?.node.r ?? n.r) !== n.r);
		const settle = resizeAlpha === undefined ? (spawnSet.size > 0 ? GROWTH_ALPHA : SETTLE_ALPHA) : resized ? resizeAlpha : 0;

		const seeded = seedNodes(
			layout,
			collapsed.nodes,
			this.positions,
			spawnSet.size > 0 ? { spawnFromParent: spawnSet } : undefined,
		);
		const byId = new Map<string, SimNode>();
		const nextSimNodes: SimNode[] = [];
		for (const candidate of seeded) {
			const existing = this.simNodeById.get(candidate.id);
			if (existing) {
				existing.node = candidate.node;
				nextSimNodes.push(existing);
				byId.set(existing.id, existing);
				this.positions.set(existing.id, existing);
			} else {
				nextSimNodes.push(candidate);
				byId.set(candidate.id, candidate);
				this.positions.set(candidate.id, candidate);
			}
		}

		const allEdges = collapsed.edges.filter((e) => byId.has(e.from) && byId.has(e.to));
		const allLinks: SimLink[] = allEdges.map((e) => ({ id: e.id, from: e.from, to: e.to, source: e.from, target: e.to }));

		this.autoExpandedIds = collapsed.expandedParentIds;
		this.collapsedAbsorbedBy = collapsed.absorbedBy;
		this.collapsedHiddenCount = this.countHiddenNodes(collapsed.absorbedBy);
		this.representativeOf = collapsed.representativeOf;
		this.descendantCounts = collapsed.descendantCounts;
		this.collapsedAnchorPos.clear();
		for (const parentId of collapsed.absorbedBy.keys()) {
			const sim = byId.get(parentId);
			if (sim) this.collapsedAnchorPos.set(parentId, { x: sim.x, y: sim.y });
		}

		this.simNodes = nextSimNodes;
		this.simNodeById = byId;
		this.allEdges = allEdges;
		this.edgeById = new Map(allEdges.map((e) => [e.id, e]));
		this.neighbours = neighbourMap(allLinks);
		this.nodeRadii = new Map(nextSimNodes.map((n) => [n.id, n.node.r]));

		const grouped = detectGraphGroups(collapsed.nodes, allEdges);
		this.groups = grouped.groups;
		this.nodeGroup = grouped.nodeGroup;
		this.zonesDirty = true;
		this.zoneTickCounter = 0;
		if (this.subjectsEl) this.renderSubjects();

		if (this.frozen) {
			if (spawnSet.size > 0) {
				this.activeFreeIds = new Set(spawnSet);
				applyFreezeLocks(this.simNodes, this.activeFreeIds);
				this.simulation.velocityDecay(FROZEN_VELOCITY_DECAY);
			} else {
				this.activeFreeIds = null;
				applyFreezeLocks(this.simNodes);
			}
		}

		this.refreshResolvedColors();
		this.syncViewportCulling();
		this.renderStatus();
		this.rebuildActiveSimulation(grows ? GROWTH_ALPHA : settle, true);
		if (this.frozen && spawnSet.size > 0) this.scheduleFreezeInertiaStop(FREEZE_INERTIA_MS);
	}

	private scheduleLodCheck(): void {
		if (!this.config.autoCollapseGroups || !this.layout || !this.simulation || !this.svgEl) return;
		if (this.lodCheckTimer !== null) return;
		this.lodCheckTimer = window.setTimeout(() => {
			this.lodCheckTimer = null;
			this.checkLodForViewport();
		}, LOD_CHECK_DELAY_MS);
	}

	private checkLodForViewport(): void {
		this.cancelLodCheck();
		if (!this.config.autoCollapseGroups || !this.layout || !this.simulation || !this.svgEl) return;
		this.applyLodUpdate(false);
	}

	private expandClusterNode(node: GraphNode): void {
		this.manuallyCollapsedIds.delete(node.id);
		this.manuallyExpandedIds.add(node.id);
		this.applyLodUpdate(true);
	}

	private collapseClusterNode(node: GraphNode): void {
		this.manuallyExpandedIds.delete(node.id);
		this.manuallyCollapsedIds.add(node.id);
		this.applyLodUpdate(true);
	}

	/** Incrementally merges the current layout into the live simulation without redrawing SVG elements that did not change. */
	private mergeLayoutLive(spawnIds: ReadonlySet<string>): void {
		const layout = this.layout;
		if (!layout || !this.simulation || !this.svgEl) {
			this.renderGraph(GROWTH_ALPHA, spawnIds);
			return;
		}
		// A whole folder of new files stays folded: opening it would put them all on screen.
		if (spawnIds.size <= this.config.maxVisibleNodes) this.expandAncestorsOf(spawnIds);
		this.carryPositionsByUrl();
		const visible = this.visibleNodes();
		const visibleIds = new Set(visible.map((n) => n.id));
		const visibleEdges = layout.edges.filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to));
		this.isMultiSubject = this.multiScope !== null || detectGraphGroups(visible, visibleEdges).isMultiSubject;
		const { width, height } = this.canvasSize();
		const { scale, tx, ty } = this.viewport;
		this.markSpawning(this.placeNewSubjects(visible, { x: (width / 2 - tx) / scale, y: (height / 2 - ty) / scale }));
		this.applyLodUpdate(true, spawnIds, undefined, SETTLE_ALPHA);
		// The node under the pointer or in the hand may be gone.
		if (this.hoverId !== null && !this.simNodeById.has(this.hoverId)) this.setHover(null);
		if (this.drag && !this.simNodeById.has(this.drag.id)) {
			this.drag = null;
			this.simulation.alphaTarget(0);
		}
		this.renderEmptyHint();
	}

	private renderEmptyHint(): void {
		this.overlayEl.empty();
		if (this.layout?.nodes.length !== 1) return;
		this.overlayEl.createDiv({ text: "No sections or items in this subject yet.", cls: "fit-graph-message" });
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
		new Notice(`${remotePath(url) === null ? "Importing" : "Downloading"} ${node.label}…`);
		try {
			const linkColorKey = nodeColorKey(node, this.active);
			const linkOwnEntry = this.config.nodeColors[linkColorKey];
			const linkOwnColor =
				linkOwnEntry && isResetColorValue(linkOwnEntry)
					? RESET_COLOR_VALUE
					: normalizeHexColor(linkOwnEntry);
			if (linkOwnColor) this.pendingImportedColors.set(url, linkOwnColor);
			const loadBefore = this.loading;
			await importer();
			this.scannedUrls.delete(url);
			if (this.loading === loadBefore) await this.refresh();
		} catch (error) {
			this.pendingImportedColors.delete(url);
			new Notice(`${remotePath(url) === null ? "Import" : "Download"} failed: ${error instanceof Error ? error.message : String(error)}`);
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

	/** The subject or section node of a shared-materials list; it stands for a folder and has no note of its own. */
	private isSharedFolder(node: GraphNode): boolean {
		if (node.kind !== "course" && node.kind !== "section") return false;
		return sharedCode(this.contextForNode(node)?.subject ?? "") !== null;
	}

	/** Shows a shared folder's properties: its deleted files. */
	private selectFolder(node: GraphNode): void {
		const context = this.contextForNode(node);
		if (!context) return;
		this.selectedId = node.id;
		this.updateClasses();
		this.deps.onSelect({ kind: "folder", semester: context.semester, subject: context.subject, section: node.kind === "section" ? node.section : null });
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

	private addClusterMenuItems(menu: Menu, node: GraphNode): boolean {
		const collapsedCount = node.collapsedCount ?? 0;
		if (collapsedCount > 0) {
			menu.addItem((item) =>
				item
					.setTitle(`Expand group (+${collapsedCount})`)
					.setIcon("maximize-2")
					.onClick(() => this.expandClusterNode(node)),
			);
			return true;
		}
		const descCount = this.descendantCounts.get(node.id) ?? 0;
		if (descCount >= 2) {
			menu.addItem((item) =>
				item
					.setTitle(`Collapse group (${descCount} nodes)`)
					.setIcon("minimize-2")
					.onClick(() => this.collapseClusterNode(node)),
			);
			return true;
		}
		return false;
	}

	private addColorMenuItems(menu: Menu, node: GraphNode, event: MouseEvent): boolean {
		const resolved = this.resolvedColors.get(node.id);
		const hasOwnColor = Boolean(resolved?.explicit);
		menu.addItem((item) =>
			item
				.setTitle(hasOwnColor ? "Change color…" : "Set color…")
				.setIcon("palette")
				.onClick(() => this.openColorPopover(node, event)),
		);
		if (resolved !== undefined) {
			const affectedCount = this.affectedChildrenCount(node);
			menu.addItem((item) =>
				item
					.setTitle(`Reset color${this.affectedSuffix(affectedCount)}`)
					.setIcon("rotate-ccw")
					.onClick(() => this.resetNodeColor(node)),
			);
		}
		return true;
	}

	private courseMenu(event: MouseEvent, node: GraphNode): void {
		const menu = new Menu();
		let hasItems = this.addClusterMenuItems(menu, node);
		const gid = this.nodeGroup.get(node.id);
		if (gid) {
			menu.addItem((item) =>
				item
					.setTitle("Center subject")
					.setIcon("crosshair")
					.onClick(() => this.centerOnGroup(gid)),
			);
			hasItems = true;
		}
		if (this.addColorMenuItems(menu, node, event)) hasItems = true;
		if (!hasItems) return;
		event.preventDefault();
		menu.showAtMouseEvent(event);
	}

	private itemMenu(event: MouseEvent, node: GraphNode): void {
		event.preventDefault();
		const context = this.contextForNode(node);
		const menu = new Menu();
		this.addClusterMenuItems(menu, node);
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
			menu.addItem((item) => item.setTitle("Open source URL").setIcon("globe").onClick(() => this.openExternal(node)));
		}
		this.addColorMenuItems(menu, node, event);
		if (context && context.subject !== ALL_SUBJECTS_VALUE && (node.itemId || node.address)) {
			menu.addItem((item) =>
				item
					.setTitle(sharedCode(context.subject) === null ? "Delete node (keep link)" : "Delete local file")
					.setIcon(sharedCode(context.subject) === null ? "unlink" : "trash-2")
					.onClick(() => void this.deleteGraphNode(node)),
			);
		}
		menu.showAtMouseEvent(event);
	}

	private sectionMenu(event: MouseEvent, node: GraphNode): void {
		if (!this.layout) return;
		const target = sectionTarget(node, new Map(this.layout.nodes.map((n) => [n.id, n])), true);
		const menu = new Menu();
		let hasItems = this.addClusterMenuItems(menu, node);
		if (target !== null) {
			menu.addItem((item) =>
				item
					.setTitle("Jump to section in note")
					.setIcon("corner-down-right")
					.onClick(() => void this.openSection(node, true)),
			);
			hasItems = true;
		}
		const context = this.contextForNode(node);
		const inside = this.remoteFiles()
			.filter(({ subject }) => context !== null && sameSubject(subject, context))
			.flatMap(({ subject }) => remoteLinks(subject.data).filter((link) => link.parent === node.section));
		if (context !== null && inside.length > 0) {
			menu.addItem((item) =>
				item
					.setTitle(`Download ${inside.length} ${inside.length === 1 ? "file" : "files"}`)
					.setIcon("download")
					.onClick(() => void this.downloadFiles(context, inside.map((link) => remotePath(link.url)!))),
			);
			hasItems = true;
		}
		if (node.links?.url) {
			menu.addItem((item) =>
				item
					.setTitle("Open source URL")
					.setIcon("globe")
					.onClick(() => this.openExternal(node)),
			);
			hasItems = true;
		}
		if (this.addColorMenuItems(menu, node, event)) hasItems = true;
		if (!hasItems) return;
		event.preventDefault();
		menu.showAtMouseEvent(event);
	}

	private externalMenu(event: MouseEvent, node: GraphNode): void {
		const url = node.url;
		event.preventDefault();
		const menu = new Menu();
		this.addClusterMenuItems(menu, node);
		const context = this.contextForNode(node);
		const validContext = context !== null && context.subject !== ALL_SUBJECTS_VALUE;
		if (url !== undefined && remotePath(url) !== null) {
			menu.addItem((item) => item.setTitle("Download").setIcon("download").onClick(() => void this.importGrayNode(node)));
			this.addColorMenuItems(menu, node, event);
			menu.showAtMouseEvent(event);
			return;
		}
		if (url !== undefined && validContext && this.deps.scanNode) {
			menu.addItem((item) =>
				item
					.setTitle("Scan links (depth 1)")
					.setIcon("radar")
					.onClick(() => void this.scanNodePreview(node)),
			);
		}
		if (url !== undefined && validContext && (this.deps.importNode || this.deps.importLinks)) {
			menu.addItem((item) =>
				item
					.setTitle("Import node & children")
					.setIcon("download")
					.onClick(() => void this.importGrayNode(node)),
			);
		}
		if (url !== undefined) {
			menu.addItem((item) => item.setTitle("Open in browser").setIcon("globe").onClick(() => this.openExternal(node)));
		}
		this.addColorMenuItems(menu, node, event);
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

	private attachmentMenu(event: MouseEvent, node: GraphNode): void {
		event.preventDefault();
		const menu = new Menu();
		this.addColorMenuItems(menu, node, event);
		menu.showAtMouseEvent(event);
	}

	private fitViewportForNodes(nodes: readonly SimNode[], width: number, height: number, padding?: number): Viewport {
		return fitViewport(boundsOfPositioned(nodes, this.config.nodeSizeMultiplier), width, height, padding);
	}

	private fit(animate = false): void {
		if (!this.layout) return;
		const { width, height } = this.canvasSize();
		if (width === 0 || height === 0) return;
		this.fitPending = false;
		// A group that is folded because it is off screen may open once it is in view, and takes more room then.
		this.syncCollapsedDescendantOffsets();
		const shown = this.buildLodView(this.visibleNodes(), this.layout.edges, 0, true).nodes;
		const target = this.fitViewportForNodes(seedNodes(this.layout, shown, this.positions, { spawnFromParent: true }), width, height);
		if (animate) this.animateViewportTo(target);
		else {
			this.cancelZoomAnimation();
			this.setViewport(target, { deferSimRebind: true, skipLodCheck: true, immediate: true });
			this.checkLodForViewport();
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
		if (matchedGraphNodes.length > 0 && this.expandAncestorsOf(matchedGraphNodes.map((n) => n.id))) {
			this.applyLodUpdate(true);
		}
		const seenSim = new Set<string>();
		const matchedSimNodes: SimNode[] = [];
		for (const n of matchedGraphNodes) {
			const repId = this.representativeOf.get(n.id) ?? n.id;
			if (seenSim.has(repId)) continue;
			const sim = this.simNodeById.get(repId);
			if (sim) {
				seenSim.add(repId);
				matchedSimNodes.push(sim);
			}
		}
		const target =
			matchedSimNodes.length > 0
				? this.fitViewportForNodes(matchedSimNodes, width, height, SECTION_ZOOM_PADDING)
				: this.fitViewportForNodes(this.simNodes, width, height);
		if (animate) this.animateViewportTo(target);
		else {
			this.cancelZoomAnimation();
			this.setViewport(target, { deferSimRebind: true, skipLodCheck: true, immediate: true });
			this.checkLodForViewport();
			this.rebuildActiveSimulation(0, false);
		}
	}

	private cancelZoomAnimation(): void {
		if (this.zoomAnimFrame !== null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(this.zoomAnimFrame);
		}
		this.zoomAnimFrame = null;
	}

	private animateViewportTo(target: Viewport): void {
		this.cancelZoomAnimation();
		this.cancelSimRebind();
		if (typeof requestAnimationFrame !== "function") {
			this.setViewport(target, { deferSimRebind: true, skipLodCheck: true, immediate: true });
			this.checkLodForViewport();
			this.rebuildActiveSimulation(0, false);
			return;
		}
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
				{ deferSimRebind: true, skipLodCheck: true, immediate: true },
			);
			if (rawT < 1) {
				this.zoomAnimFrame = requestAnimationFrame(step);
			} else {
				this.zoomAnimFrame = null;
				this.checkLodForViewport();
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

	private setViewport(
		viewport: Viewport,
		options?: { deferSimRebind?: boolean; skipLodCheck?: boolean; immediate?: boolean },
	): void {
		this.viewport = viewport;
		// Apply the SVG world transform immediately so panning/zooming feels 1:1 with zero input latency.
		this.worldEl?.setAttribute("transform", `translate(${viewport.tx} ${viewport.ty}) scale(${viewport.scale})`);
		const deferRebind = Boolean(options?.deferSimRebind);
		const skipLod = Boolean(options?.skipLodCheck);
		if (options?.immediate || typeof requestAnimationFrame !== "function") {
			if (this.viewportFrame !== null && typeof cancelAnimationFrame === "function") {
				cancelAnimationFrame(this.viewportFrame);
				this.viewportFrame = null;
			}
			this.flushViewportUpdate(deferRebind, skipLod);
			return;
		}
		if (this.viewportFrame === null) {
			this.pendingViewportDeferRebind = deferRebind;
			this.pendingViewportSkipLod = skipLod;
			this.viewportFrame = requestAnimationFrame(() => {
				this.viewportFrame = null;
				this.flushViewportUpdate(this.pendingViewportDeferRebind, this.pendingViewportSkipLod);
			});
		} else {
			this.pendingViewportDeferRebind = this.pendingViewportDeferRebind && deferRebind;
			this.pendingViewportSkipLod = this.pendingViewportSkipLod && skipLod;
		}
	}

	private flushViewportUpdate(deferSimRebind: boolean, skipLodCheck: boolean): void {
		this.zoomLabelEl.setText(`${zoomPercent(this.viewport)}%`);
		this.updateLabelOpacity();
		this.syncViewportCulling();
		if (!skipLodCheck) this.scheduleLodCheck();
		if (!deferSimRebind) this.scheduleSimRebind();
	}

	private updateLabelOpacity(): void {
		const opacity = labelOpacity(this.viewport.scale, this.config.textFadeMultiplier);
		this.canvasEl.style.setProperty("--fit-graph-label-opacity", opacity.toFixed(2));
		this.svgEl?.toggleClass("is-labels-hidden", opacity <= 0.01);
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
		rebindSimulation(
			this.simulation,
			subset.nodes,
			subset.links,
			this.config,
			isPartialSubset,
			this.nodeGroup,
			{ multiSubject: this.isMultiSubject },
		);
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
	 * Reuses cached convex-hull geometry during pan/zoom so hull math only runs when node positions move.
	 */
	private renderZones(forceRecompute = false): void {
		const zonesLayer = this.zonesLayerEl;
		if (!zonesLayer) return;
		if (this.groups.length === 0) {
			for (const entry of this.zoneEls.values()) entry.group.remove();
			this.zoneEls.clear();
			this.cachedZones = [];
			this.zonesDirty = false;
			return;
		}
		const { width, height } = this.canvasSize();
		if (width === 0 || height === 0) return;

		const shouldRecompute = forceRecompute || this.zonesDirty || this.cachedZones.length === 0;
		if (shouldRecompute) {
			this.cachedZones = computeGroupZones(
				this.groups,
				this.simNodeById,
				this.nodeRadii,
				this.config.nodeSizeMultiplier,
			);
			this.zonesDirty = false;
		}

		const rect = viewportWorldRect(this.viewport, width, height, VIEWPORT_DOM_MARGIN_PX);
		const mounted = new Set<string>();

		for (const zone of this.cachedZones) {
			if (!isZoneInRect(zone, rect)) continue;
			mounted.add(zone.group.id);
			let entry = this.zoneEls.get(zone.group.id);
			const newlyMounted = !entry;
			if (!entry) {
				const groupEl = svgEl(zonesLayer, "g", {}, `fit-graph-zone is-color-${zone.group.colorIndex}`);
				const pathEl = svgEl(
					groupEl,
					"path",
					{ fill: `url(#${this.zoneGradPrefix}-${zone.group.colorIndex})` },
					"fit-graph-zone-fill",
				);
				const labelEl = svgEl(groupEl, "text", {}, "fit-graph-zone-label");
				entry = { group: groupEl, path: pathEl, label: labelEl };
				this.zoneEls.set(zone.group.id, entry);
			}
			if (shouldRecompute || newlyMounted) {
				entry.path.setAttribute("d", zone.path);
				entry.label.textContent = zone.group.label;
				entry.label.setAttribute("x", coord(zone.labelX));
				entry.label.setAttribute("y", coord(zone.labelY));
			}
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

		this.renderZones(false);

		// Prune mounted DOM elements whose backing nodes/edges were collapsed or removed.
		for (const [id, el] of this.nodeEls) {
			if (!this.simNodeById.has(id)) {
				el.remove();
				this.nodeEls.delete(id);
				this.renderedNodeSig.delete(id);
				this.lastNodePos.delete(id);
			}
		}
		for (const [id, line] of this.edgeEls) {
			if (!this.edgeById.has(id)) {
				line.remove();
				this.edgeEls.delete(id);
				this.lastEdgeState.delete(id);
			}
		}

		const rect = viewportWorldRect(this.viewport, width, height, VIEWPORT_DOM_MARGIN_PX);
		const size = this.config.nodeSizeMultiplier;
		const labelHalfWidth = this.config.maxTextWidth / 2;
		const lit = this.hoverId === null ? null : (this.neighbours.get(this.hoverId) ?? new Set<string>());

		for (const sim of this.simNodes) {
			const shouldMount =
				sim.id === this.drag?.id ||
				sim.id === this.hoverId ||
				this.spawningIds.has(sim.id) ||
				isNodeInRect(sim, sim.node.r, sim.node.kind, rect, size, labelHalfWidth);
			let existing = this.nodeEls.get(sim.id);
			const sig = this.nodeSignature(sim.node);
			// A dragged node keeps its element: replacing it would end the drag. It is redrawn when the drag ends.
			if (shouldMount && existing && sim.id !== this.drag?.id && this.renderedNodeSig.get(sim.id) !== sig) {
				existing.remove();
				this.nodeEls.delete(sim.id);
				this.renderedNodeSig.delete(sim.id);
				this.lastNodePos.delete(sim.id);
				existing = undefined;
			}
			if (shouldMount && !existing) {
				const el = this.renderNode(nodesLayer, sim);
				el.setAttribute("transform", `translate(${coord(sim.x)} ${coord(sim.y)})`);
				el.toggleClass("is-dim", !matchesFilter(sim.node, this.filter));
				el.toggleClass("is-selected", sim.id === this.selectedId);
				el.toggleClass("is-importing", this.importingIds.has(sim.id));
				el.toggleClass("is-scanning", this.scanningIds.has(sim.id));
				el.toggleClass("is-new", this.newNodeIds.has(sim.id) || Boolean(sim.node.isNew));
				el.toggleClass("is-spawning", this.spawningIds.has(sim.id));
				this.applyNodeColorToEl(el, sim.id);
				if (this.hoverId !== null) {
					el.toggleClass("is-highlight", sim.id === this.hoverId || (lit?.has(sim.id) ?? false));
				}
				this.nodeEls.set(sim.id, el);
				this.renderedNodeSig.set(sim.id, sig);
				this.lastNodePos.set(sim.id, { x: sim.x, y: sim.y });
			} else if (!shouldMount && existing) {
				existing.remove();
				this.nodeEls.delete(sim.id);
				this.renderedNodeSig.delete(sim.id);
				this.lastNodePos.delete(sim.id);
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
				if (this.hoverId !== null) {
					line.toggleClass("is-highlight", edge.from === this.hoverId || edge.to === this.hoverId);
				}
				this.positionEdgeLine(edge.id, line, from, to, size, true);
				this.edgeEls.set(edge.id, line);
			} else if (!shouldMount && existing) {
				existing.remove();
				this.edgeEls.delete(edge.id);
				this.lastEdgeState.delete(edge.id);
			}
		}
	}

	private positionEdgeLine(
		edgeId: string,
		line: SVGLineElement,
		from: SimNode,
		to: SimNode,
		size: number,
		force = false,
	): void {
		const segment = edgeSegment(from, from.node.r * size, to, to.node.r * size);
		const prev = this.lastEdgeState.get(edgeId);
		if (!segment) {
			if (!force && prev?.hidden) return;
			line.setAttribute("visibility", "hidden");
			this.lastEdgeState.set(edgeId, { x1: 0, y1: 0, x2: 0, y2: 0, hidden: true });
			return;
		}
		if (
			!force &&
			prev &&
			!prev.hidden &&
			Math.abs(prev.x1 - segment.x1) < POS_EPSILON &&
			Math.abs(prev.y1 - segment.y1) < POS_EPSILON &&
			Math.abs(prev.x2 - segment.x2) < POS_EPSILON &&
			Math.abs(prev.y2 - segment.y2) < POS_EPSILON
		) {
			return;
		}
		if (force || !prev || prev.hidden) {
			line.setAttribute("visibility", "visible");
		}
		line.setAttribute("x1", coord(segment.x1));
		line.setAttribute("y1", coord(segment.y1));
		line.setAttribute("x2", coord(segment.x2));
		line.setAttribute("y2", coord(segment.y2));
		this.lastEdgeState.set(edgeId, {
			x1: segment.x1,
			y1: segment.y1,
			x2: segment.x2,
			y2: segment.y2,
			hidden: false,
		});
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
		this.cancelPendingFrames();
		this.cancelLodCheck();
		this.clearFreezeInertiaTimer();
		this.stopSimulation();
		this.svgEl?.remove();
		this.svgEl = null;
		this.worldEl = null;
		this.zonesLayerEl = null;
		this.edgesLayerEl = null;
		this.nodesLayerEl = null;
		this.zoneEls.clear();
		this.cachedZones = [];
		this.zonesDirty = true;
		this.zoneTickCounter = 0;
		this.nodeEls.clear();
		this.edgeEls.clear();
		this.renderedNodeSig.clear();
		this.lastNodePos.clear();
		this.lastEdgeState.clear();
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
	 * Rebuild the SVG and the viewport-culled simulation. Only active LOD nodes and edges inside the
	 * visible viewport are mounted in the DOM or simulated.
	 */
	private renderGraph(reheat: number, spawnIds?: ReadonlySet<string>): void {
		const layout = this.layout;
		if (!layout) return;

		this.syncCollapsedDescendantOffsets();
		this.carryPositionsByUrl();
		this.clearCanvas();
		this.refreshResolvedColors();

		const visible = this.visibleNodes();
		const visibleIds = new Set(visible.map((n) => n.id));
		const visibleEdges = layout.edges.filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to));
		const fullGrouped = detectGraphGroups(visible, visibleEdges);
		this.isMultiSubject = this.multiScope !== null || fullGrouped.isMultiSubject;

		const { width, height } = this.canvasSize();
		const hasSize = width > 0 && height > 0;
		let folderNodes: GraphNode[] = [];
		if (hasSize && this.pendingZoomFolder !== null && this.data) {
			folderNodes = nodesForFolder(layout, this.data, this.pendingZoomFolder);
			this.pendingZoomFolder = null;
			this.fitPending = folderNodes.length === 0;
			this.expandAncestorsOf(folderNodes.map((n) => n.id));
		}
		const wholeFit = hasSize && this.fitPending;
		if (wholeFit) {
			this.fitPending = false;
			this.openedAt = Date.now();
		}

		if (spawnIds && spawnIds.size <= this.config.maxVisibleNodes) this.expandAncestorsOf(spawnIds);
		if (this.selectedId) this.expandAncestorsOf([this.selectedId]);

		this.placeNewSubjects(visible);
		if (folderNodes.length > 0) {
			this.viewport = fitViewport(boundsOf(folderNodes.map((n) => ({ ...n, ...this.positions.get(n.id) }))), width, height, SECTION_ZOOM_PADDING);
		}
		const collapsed = this.buildLodView(visible, layout.edges, wholeFit ? 0 : DEFAULT_BUDGET_HYSTERESIS, wholeFit);
		this.autoExpandedIds = collapsed.expandedParentIds;
		this.collapsedAbsorbedBy = collapsed.absorbedBy;
		this.collapsedHiddenCount = this.countHiddenNodes(collapsed.absorbedBy);
		this.representativeOf = collapsed.representativeOf;
		this.descendantCounts = collapsed.descendantCounts;

		const nodes = seedNodes(
			layout,
			collapsed.nodes,
			this.positions,
			// Every subject has its place by now, so a node without one was hidden or is new.
			{ spawnFromParent: true },
		);
		const known = nodes.filter((n) => this.positions.has(n.id)).length;
		const byId = new Map<string, SimNode>(nodes.map((n) => [n.id, n]));
		const allEdges = collapsed.edges.filter((e) => byId.has(e.from) && byId.has(e.to));
		const allLinks: SimLink[] = allEdges.map((e) => ({ id: e.id, from: e.from, to: e.to, source: e.from, target: e.to }));

		this.collapsedAnchorPos.clear();
		for (const parentId of collapsed.absorbedBy.keys()) {
			const sim = byId.get(parentId);
			if (sim) this.collapsedAnchorPos.set(parentId, { x: sim.x, y: sim.y });
		}

		const grouped = detectGraphGroups(collapsed.nodes, allEdges);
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

		// Refine viewport against seeded/collapsed coordinates when fitting or focusing a folder.
		if (hasSize) {
			if (folderNodes.length > 0) {
				const shown = new Set(folderNodes.map((n) => this.representativeOf.get(n.id) ?? n.id));
				this.viewport = this.fitViewportForNodes(nodes.filter((n) => shown.has(n.id)), width, height, SECTION_ZOOM_PADDING);
			} else if (wholeFit) {
				this.viewport = this.fitViewportForNodes(nodes, width, height);
			}
		}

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
		for (const type of NODE_TYPES) {
			const symbol = svgEl(defs, "symbol", {
				id: `${this.iconPrefix}-${type}`,
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				"stroke-width": 2,
				"stroke-linecap": "round",
				"stroke-linejoin": "round",
			});
			for (const primitive of NODE_TYPE_SVG[type]) {
				svgEl(symbol, primitive.tag, primitive.attrs);
			}
		}
		this.worldEl = svgEl(svg, "g", {}, "fit-graph-world");
		this.zonesLayerEl = svgEl(this.worldEl, "g", {}, "fit-graph-zones");
		this.edgesLayerEl = svgEl(this.worldEl, "g", {}, "fit-graph-edges");
		this.nodesLayerEl = svgEl(this.worldEl, "g", {}, "fit-graph-nodes");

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
			{ multiSubject: this.isMultiSubject },
		);
		this.simulation = simulation;
		this.activeSimNodeIds = initialSubset.onScreenIds;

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

		simulation.on("tick", () => {
			this.zonesDirty = true;
			this.updatePositions(false);
		});
		simulation.on("end", () => {
			this.updatePositions(true);
			this.syncViewportCulling();
		});
		this.attachPanZoom(svg);
		this.renderEmptyHint();

		// Apply viewport transform and mount only the on-screen SVG zones/nodes/edges synchronously.
		this.setViewport(this.viewport, { deferSimRebind: true, skipLodCheck: true, immediate: true });
		this.renderStatus();

		if (this.frozen) {
			if (spawnIds && spawnIds.size > 0 && initialSubset.nodes.length > 0) {
				simulation.alpha(GROWTH_ALPHA).restart();
				this.scheduleFreezeInertiaStop();
			} else {
				simulation.alphaTarget(0).stop();
			}
			return;
		}

		const alpha = known < nodes.length ? Math.max(reheat, GROWTH_ALPHA) : reheat;
		if (initialSubset.nodes.length > 0 && alpha > simulation.alphaMin()) {
			simulation.alpha(alpha).restart();
		}
	}

	/** Coalesces rapid simulation ticks into at most one DOM write per animation frame. */
	private schedulePositionUpdate(): void {
		this.zonesDirty = true;
		if (typeof requestAnimationFrame !== "function") {
			this.updatePositions(false);
			return;
		}
		if (this.positionFrame !== null) return;
		this.positionFrame = requestAnimationFrame(() => {
			this.positionFrame = null;
			this.updatePositions(false);
		});
	}

	/** Updates transforms ONLY for currently mounted on-screen zones, nodes, and edges whose coordinates changed. */
	private updatePositions(forceZones = false): void {
		const size = this.config.nodeSizeMultiplier;
		if (forceZones) {
			this.zoneTickCounter = 0;
			this.zonesDirty = true;
			this.renderZones(true);
		} else if (this.zonesDirty) {
			this.zoneTickCounter++;
			if (this.zoneTickCounter >= ZONE_TICK_STRIDE) {
				this.zoneTickCounter = 0;
				this.renderZones(true);
			}
		}
		for (const [id, el] of this.nodeEls) {
			const node = this.simNodeById.get(id);
			if (!node) continue;
			const prev = this.lastNodePos.get(id);
			if (prev && Math.abs(prev.x - node.x) < POS_EPSILON && Math.abs(prev.y - node.y) < POS_EPSILON) {
				continue;
			}
			el.setAttribute("transform", `translate(${coord(node.x)} ${coord(node.y)})`);
			this.lastNodePos.set(id, { x: node.x, y: node.y });
		}
		for (const [id, line] of this.edgeEls) {
			const edge = this.edgeById.get(id);
			if (!edge) continue;
			const from = this.simNodeById.get(edge.from);
			const to = this.simNodeById.get(edge.to);
			if (!from || !to) continue;
			this.positionEdgeLine(id, line, from, to, size, false);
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
		const size = Math.min(24, Math.max(10, r * 1.0));
		const half = size / 2;
		svgEl(
			parent,
			"use",
			{
				href: `#${this.iconPrefix}-${type}`,
				x: coord(-half),
				y: coord(-half),
				width: coord(size),
				height: coord(size),
			},
			"fit-graph-icon",
		);
	}

	private renderNode(parent: Element, sim: SimNode): SVGGElement {
		const node = sim.node;
		const r = node.r * this.config.nodeSizeMultiplier;
		const collapsedCount = node.collapsedCount ?? 0;
		const isCluster = collapsedCount > 0;
		const isNew = Boolean(node.isNew) || this.newNodeIds.has(node.id);
		const classes = ["fit-graph-node", `is-${node.kind}`, `is-${node.tone}`];
		if (node.dashed) classes.push("is-dashed");
		if (node.gray) classes.push("is-gray");
		if (node.preview) classes.push("is-preview");
		if (isNew) classes.push("is-new");
		if (isCluster) classes.push("is-cluster");
		const group = svgEl(parent, "g", {}, classes.join(" "));
		const tooltip = this.nodeTooltip(node);
		svgEl(group, "title").textContent = tooltip;
		// Inner wrapper isolates CSS growth/scale animation from outer SVG `translate(x y)`.
		const inner = svgEl(group, "g", {}, "fit-graph-node-inner");

		const sharedFolder = this.isSharedFolder(node);
		if (isCluster) {
			group.setAttribute("tabindex", "0");
			group.setAttribute("role", "button");
			group.setAttribute("aria-label", tooltip);
			svgEl(inner, "circle", { r: r + SELECTION_RING_GAP }, "fit-graph-ring");
			const expand = (): void => {
				if (sharedFolder) this.selectFolder(node);
				this.expandClusterNode(node);
			};
			group.addEventListener("click", () => {
				if (!this.suppressClick) expand();
			});
			group.addEventListener("keydown", (event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					expand();
				}
			});
			if (node.kind === "course") {
				group.addEventListener("contextmenu", (event) => this.courseMenu(event, node));
			} else if (node.kind === "item") {
				group.addEventListener("contextmenu", (event) => this.itemMenu(event, node));
			} else if (node.kind === "external") {
				group.addEventListener("contextmenu", (event) => this.externalMenu(event, node));
			} else if (node.kind === "section") {
				group.addEventListener("contextmenu", (event) => this.sectionMenu(event, node));
			} else if (node.kind === "attachment") {
				group.addEventListener("contextmenu", (event) => this.attachmentMenu(event, node));
			}
		} else {
			if (sharedFolder) {
				group.setAttribute("tabindex", "0");
				group.setAttribute("role", "button");
				group.setAttribute("aria-label", tooltip);
				svgEl(inner, "circle", { r: r + SELECTION_RING_GAP }, "fit-graph-ring");
				group.addEventListener("click", () => {
					if (!this.suppressClick) this.selectFolder(node);
				});
				group.addEventListener("keydown", (event) => {
					if (event.key === "Enter" || event.key === " ") {
						event.preventDefault();
						this.selectFolder(node);
					}
				});
			}
			if (node.kind === "course") {
				group.addEventListener("contextmenu", (event) => this.courseMenu(event, node));
			}
			if (node.kind === "attachment") {
				group.addEventListener("contextmenu", (event) => this.attachmentMenu(event, node));
			}
			if (node.kind === "item") {
				group.setAttribute("tabindex", "0");
				group.setAttribute("role", "button");
				group.setAttribute("aria-label", tooltip);
				svgEl(inner, "circle", { r: r + SELECTION_RING_GAP }, "fit-graph-ring");
				group.addEventListener("click", (event) => {
					if (this.suppressClick) return;
					if ((event?.ctrlKey || event?.metaKey) && node.url) {
						event.preventDefault();
						this.openExternal(node);
						return;
					}
					this.select(node);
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
				group.addEventListener("click", (event) => {
					if (this.suppressClick) return;
					if ((event?.ctrlKey || event?.metaKey) && node.url) {
						event.preventDefault();
						this.openExternal(node);
						return;
					}
					this.handleGrayClick(node);
				});
				group.addEventListener("contextmenu", (event) => this.externalMenu(event, node));
				group.addEventListener("keydown", (event) => {
					if (event.key === "Enter" || event.key === " ") {
						event.preventDefault();
						this.handleGrayClick(node);
					}
				});
			}
			if (node.kind === "section") {
				group.addEventListener("contextmenu", (event) => this.sectionMenu(event, node));
				if (node.links !== undefined && !sharedFolder) {
					const isPageSectionNode = node.links.hub === null && node.links.page === null && node.links.foundIn !== null;
					group.setAttribute("tabindex", "0");
					group.setAttribute("role", "button");
					group.setAttribute("aria-label", tooltip);
					svgEl(inner, "circle", { r: r + SELECTION_RING_GAP }, "fit-graph-ring");
					group.addEventListener("click", (event) => {
						if (this.suppressClick) return;
						if ((event?.ctrlKey || event?.metaKey) && node.links?.url) {
							event.preventDefault();
							this.openExternal(node);
							return;
						}
						if (isPageSectionNode) {
							this.selectedId = node.id;
							this.updateClasses();
						} else {
							void this.openSection(node, false);
						}
					});
					group.addEventListener("dblclick", () => void this.openSection(node, true));
					group.addEventListener("keydown", (event) => {
						if (event.key === "Enter" || event.key === " ") {
							event.preventDefault();
							void this.openSection(node, isPageSectionNode);
						}
					});
				}
			}
		}
		if (this.nodeUrl(node) !== null) {
			group.addEventListener("auxclick", (event) => {
				if (event?.button !== 1) return;
				event.preventDefault();
				this.openExternal(node);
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
		if (isCluster) {
			if (node.kind === "section") {
				const hr = r + 4;
				svgEl(
					inner,
					"rect",
					{ x: -hr, y: -hr, width: hr * 2, height: hr * 2, rx: SECTION_CORNER + 3 },
					"fit-graph-cluster-halo",
				);
			} else {
				svgEl(inner, "circle", { r: r + 4.5 }, "fit-graph-cluster-halo");
			}
		}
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
			const estimate = node.estimate === undefined ? "" : `~${node.estimate}`;
			const statusText = node.state === "done" ? "✓" : node.rating !== null ? String(node.rating) : estimate;
			if (statusText !== "") {
				const bx = r * 0.72;
				const by = -r * 0.72;
				const pill = svgEl(inner, "g", { transform: `translate(${coord(bx)} ${coord(by)})` }, "fit-graph-status-pill");
				const half = Math.max(7, statusText.length * 3 + 1.5);
				svgEl(pill, "rect", { x: -half, y: -7, width: half * 2, height: 14, rx: 7 }, "fit-graph-status-bg");
				svgEl(pill, "text", { y: 0 }, "fit-graph-status-text").textContent = statusText;
			}
		}
		if (isCluster) {
			const badgeText = `+${collapsedCount}`;
			const pillW = Math.max(22, badgeText.length * 7 + 10);
			const pillH = 16;
			const bx = r * 0.68;
			const by = r * 0.68;
			const pill = svgEl(inner, "g", { transform: `translate(${coord(bx)} ${coord(by)})` }, "fit-graph-cluster-pill");
			svgEl(
				pill,
				"rect",
				{ x: coord(-pillW / 2), y: coord(-pillH / 2), width: pillW, height: pillH, rx: pillH / 2 },
				"fit-graph-cluster-bg",
			);
			svgEl(pill, "text", { y: 0 }, "fit-graph-cluster-text").textContent = badgeText;
		}
		// Subtle new-file indicator dot (only emitted when node is actually new to keep SVG light).
		if (isNew && (node.kind === "item" || node.kind === "external")) {
			svgEl(inner, "circle", { cx: coord(-r * 0.72), cy: coord(-r * 0.72), r: 4 }, "fit-graph-new-dot");
		}
		if (node.kind === "section" || node.kind === "item" || node.kind === "external") {
			svgEl(inner, "text", { y: r + LABEL_OFFSET }, "fit-graph-label").textContent = this.formattedLabel(node);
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
		this.schedulePositionUpdate();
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
			this.updatePositions(true);
			this.syncViewportCulling();
			this.scheduleFreezeInertiaStop(FREEZE_INERTIA_MS);
		} else {
			sim.fx = null;
			sim.fy = null;
			this.simulation?.alphaTarget(0);
			this.updatePositions(true);
			this.syncViewportCulling();
			this.scheduleSimRebind();
		}
		if (!group.matches(":hover")) this.setHover(null);
	}

	private nodeTooltip(node: GraphNode): string {
		const suffix =
			(node.collapsedCount ?? 0) > 0
				? ` (+${node.collapsedCount} grouped — click to expand)`
				: "";
		if (node.kind === "section" && node.links?.hub === null && node.links.page === null && node.links.foundIn !== null) {
			return `${node.title} — double-click to jump to section in ${node.links.foundIn}${suffix}`;
		}
		if (node.kind !== "item") return `${node.title}${suffix}`;
		const pages = node.pages === undefined ? "" : `, ${pagesText(node.pages)}${node.estimate === undefined ? "" : `, about ${node.estimate}/10`}`;
		const rating = node.rating === null ? "unrated" : `rating ${node.rating}`;
		return `${node.title} - ${rating}${pages}, ${node.state ?? "not done"}${suffix}`;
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
			if (node.url) {
				this.openExternal(node);
				return;
			}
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
	const store = new SubjectStore();
	plugin.registerView(VIEW_TYPE_GRAPH, (leaf) => new GraphView(leaf, deps, store));
	plugin.addCommand({
		id: "open-study-graph",
		name: "Open study graph",
		callback: () => {
			void openGraph(plugin);
		},
	});
}
