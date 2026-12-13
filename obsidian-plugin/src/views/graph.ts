import {
	DropdownComponent,
	FileSystemAdapter,
	ItemView,
	Menu,
	Notice,
	Plugin,
	Setting,
	TFile,
	ToggleComponent,
	ViewStateResult,
	WorkspaceLeaf,
	setIcon,
} from "obsidian";
import type { App } from "obsidian";
import { Backend, BackendError } from "../backend";
import type { ListItemsResult, NoteLinks } from "../contract";
import {
	DISPLAY_SLIDERS,
	FORCE_SLIDERS,
	GRAPH_SLIDERS,
	OBSIDIAN_GRAPH_DEFAULTS,
	WARMUP_TICKS,
	configureForces,
	createSimulation,
	edgeSegment,
	labelOpacity,
	neighbourMap,
	seedNodes,
} from "./graph-forces";
import type { GraphConfig, GraphSimulation, GraphSliderKey, Point, SimLink, SimNode } from "./graph-forces";
import {
	GraphFilter,
	GraphLayout,
	GraphNode,
	NODE_TYPE_INFO,
	NODE_TYPE_SVG,
	type NodeType,
	nodeShape,
	type NoteTarget,
	sectionTarget,
	targetLine,
	Viewport,
	ZOOM_STEP,
	actualSizeViewport,
	boundsOf,
	buildGraphLayout,
	fitViewport,
	matchesFilter,
	notePath,
	toVaultPath,
	zoomAt,
	zoomPercent,
} from "./graph-layout";
import type { Selection } from "./inspector-model";

export const VIEW_TYPE_GRAPH = "fit-tracker-graph";

const SVG_NS = "http://www.w3.org/2000/svg";
const SELECTION_RING_GAP = 8;
const SECTION_CORNER = 9;
const LABEL_OFFSET = 16;
const ARROW_SIZE = 8;
const DRAG_THRESHOLD = 4;
const DRAG_ALPHA_TARGET = 0.3;
const REHEAT_ALPHA = 0.3;
const SETTLE_ALPHA = 0.1;
const WHEEL_ZOOM_SPEED = 0.0015;
const SAVE_DELAY_MS = 400;

let arrowCounter = 0;

export interface GraphContext {
	semester: string;
	subject: string;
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
	/** Subject to show when the view carries no state of its own (e.g. the subjects panel selection). */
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
	{ cls: "is-gray", text: "Out of range / Link" },
	{ cls: "is-section", text: "Section hub" },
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

/** Main-pane study map: a force-directed graph of course hub, items, gray links and attachments. */
export class GraphView extends ItemView {
	private readonly deps: GraphDeps;
	private subjectRef: GraphContext | null = null;
	private data: ListItemsResult | null = null;
	/** Unfetched links of the subject's notes, drawn as fallback gray nodes. */
	private noteLinks: NoteLinks[] = [];
	private layout: GraphLayout | null = null;
	private active: GraphContext | null = null;
	private filter: GraphFilter = "all";
	private config: GraphConfig = { ...OBSIDIAN_GRAPH_DEFAULTS };
	private selectedId: string | null = null;
	private importingIds = new Set<string>();
	private viewport: Viewport = { scale: 1, tx: 0, ty: 0 };
	private fitPending = true;
	private loading = 0;

	private simulation: GraphSimulation | null = null;
	private simNodes: SimNode[] = [];
	private links: SimLink[] = [];
	private neighbours = new Map<string, Set<string>>();
	/** Live simulation nodes by id; their x/y survive a redraw of the same subject. */
	private positions = new Map<string, Point>();
	private nodeEls = new Map<string, SVGGElement>();
	private edgeEls = new Map<string, SVGLineElement>();
	private hoverId: string | null = null;
	private drag: { id: string; x: number; y: number; moved: boolean } | null = null;
	private suppressClick = false;
	private saveTimer: number | null = null;
	private readonly arrowId = `fit-graph-arrow-${++arrowCounter}`;

	private subtitleEl!: HTMLElement;
	private typesEl!: HTMLElement;
	private subjectDropdown!: DropdownComponent;
	private attachmentsToggle!: ToggleComponent;
	private canvasEl!: HTMLElement;
	private settingsEl: HTMLElement | null = null;
	private svgEl: SVGSVGElement | null = null;
	private worldEl: SVGGElement | null = null;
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
			this.subjectRef = { semester: next.semester, subject: next.subject };
			this.fitPending = true;
		}
		await super.setState(state, result);
		if (this.canvasEl) await this.refresh();
	}

	async onOpen(): Promise<void> {
		this.config = (await this.deps.graphConfig?.load()) ?? { ...OBSIDIAN_GRAPH_DEFAULTS };
		this.buildShell();
		await this.refresh();
	}

	async onClose(): Promise<void> {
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

	/** Show a specific subject; the next load fits the graph into the canvas. */
	async setSubject(context: GraphContext): Promise<void> {
		this.subjectRef = context;
		this.fitPending = true;
		this.selectedId = null;
		this.positions.clear();
		await this.refresh();
		this.app.workspace.requestSaveLayout();
	}

	/** Highlight an item selected elsewhere (e.g. in the inspector) without calling onSelect. */
	selectAddress(section: string, address: string): void {
		const node = this.layout?.nodes.find((n) => n.kind === "item" && n.section === section && n.address === address);
		this.selectedId = node?.id ?? null;
		this.updateClasses();
	}

	/** Re-read the TOML-backed snapshot and redraw, keeping zoom, filter, selection and node positions. */
	async refresh(): Promise<void> {
		if (!this.canvasEl) return;
		const token = ++this.loading;
		try {
			const context = this.subjectRef ?? (await this.deps.context());
			if (token !== this.loading) return;
			if (!context) {
				this.showMessage("Choose a subject to see its study map.");
				return;
			}
			const backend = this.deps.backend();
			const [subjects, data, links] = await Promise.all([
				backend.listSubjects(context.semester),
				backend.listItems(context.semester, context.subject),
				// External nodes are extra: a failing `links` leaves the graph without them.
				Promise.resolve()
					.then(() => backend.links(context.semester, context.subject))
					.catch(() => null),
			]);
			if (token !== this.loading) return;
			if (!this.active || this.active.semester !== context.semester || this.active.subject !== context.subject) {
				this.fitPending = true;
				this.selectedId = null;
				this.positions.clear();
				this.deps.onSubjectChange?.();
			}
			this.active = context;
			this.subjectDropdown.selectEl.empty();
			for (const subject of subjects) {
				this.subjectDropdown.addOption(subject.code, `${subject.code} - ${subject.title}`);
			}
			this.subjectDropdown.setValue(context.subject).setDisabled(subjects.length === 0);
			this.data = data;
			this.noteLinks = links?.notes ?? [];
			this.layout = buildGraphLayout(data, this.noteLinks);
			this.renderTypeLegend();
			if (this.selectedId && !this.layout.nodes.some((n) => n.id === this.selectedId)) this.selectedId = null;
			this.subtitleEl.setText(`${data.subject.code} / ${data.subject.title}`);
			this.renderGraph(SETTLE_ALPHA);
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
		heading.createEl("h2", { text: "Your study map", cls: "fit-graph-title" });
		this.subtitleEl = heading.createDiv({ cls: "fit-graph-subtitle" });
		const selectors = header.createDiv({ cls: "fit-graph-selectors" });
		const subjectHost = selectors.createEl("label", { cls: "fit-graph-subject" });
		subjectHost.createSpan({ text: "Subject" });
		this.subjectDropdown = new DropdownComponent(subjectHost).setDisabled(true).onChange((subject) => {
			if (this.active) return this.setSubject({ semester: this.active.semester, subject });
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

		const controls = root.createDiv({ cls: "fit-graph-controls" });
		const chips = controls.createDiv({ cls: "fit-graph-chips" });
		chips.createSpan({ text: "Size: Rating 1–10", cls: "fit-graph-chip is-active" });
		chips.createSpan({ text: "Colour: Completion", cls: "fit-graph-chip" });
		const attachments = controls.createDiv({ cls: "fit-graph-attachments" });
		attachments.createSpan({ text: "Attachments", cls: "fit-graph-chip" });
		this.attachmentsToggle = new ToggleComponent(attachments).setValue(this.config.showAttachments).onChange((value) => {
			if (value !== this.config.showAttachments) this.updateConfig({ showAttachments: value });
		});

		this.canvasEl = root.createDiv({ cls: "fit-graph-canvas" });
		this.overlayEl = this.canvasEl.createDiv({ cls: "fit-graph-overlay" });
		const settingsButton = this.canvasEl.createEl("button", {
			cls: "fit-graph-settings-button clickable-icon",
			attr: { "aria-label": "Graph settings" },
		});
		setIcon(settingsButton, "settings");
		settingsButton.addEventListener("click", () => this.toggleSettings());

		const legend = root.createDiv({ cls: "fit-graph-legend" });
		const keys = legend.createDiv({ cls: "fit-graph-legend-row" });
		for (const entry of LEGEND) {
			const key = keys.createDiv({ cls: "fit-graph-key" });
			key.createSpan({ cls: `fit-graph-swatch ${entry.cls}` });
			key.createSpan({ text: entry.text });
		}
		this.typesEl = legend.createDiv({ cls: "fit-graph-legend-row fit-graph-types" });
		const footer = legend.createDiv({ cls: "fit-graph-legend-row is-footer" });
		footer.createSpan({
			text: "Click a node to inspect it, double-click to open its note, press Delete or right-click to turn it into a link. Gray nodes are out of crawl range: click once to select, click again to import with children.",
			cls: "fit-graph-hint",
		});
		const zoom = footer.createDiv({ cls: "fit-graph-zoom" });
		this.zoomButton(zoom, "−", "Zoom out", () => this.zoomBy(1 / ZOOM_STEP));
		this.zoomLabelEl = this.zoomButton(zoom, "100%", "Actual size", () => {
			const { width, height } = this.canvasSize();
			this.setViewport(actualSizeViewport(width, height));
		});
		this.zoomButton(zoom, "+", "Zoom in", () => this.zoomBy(ZOOM_STEP));
		this.zoomButton(zoom, "Fit", "Fit graph to view", () => this.fit());

		this.resizeObserver = new ResizeObserver(() => {
			if (this.fitPending && this.layout) this.fit();
		});
		this.resizeObserver.observe(this.canvasEl);
	}

	private zoomButton(parent: HTMLElement, text: string, label: string, onClick: () => void): HTMLElement {
		const button = parent.createEl("button", { text, cls: "fit-graph-zoom-button", attr: { "aria-label": label } });
		button.addEventListener("click", onClick);
		return button;
	}

	private toggleSettings(): void {
		if (this.settingsEl) {
			this.settingsEl.remove();
			this.settingsEl = null;
			return;
		}
		this.settingsEl = this.canvasEl.createDiv({ cls: "fit-graph-settings" });
		this.renderSettings();
	}

	private renderSettings(): void {
		const panel = this.settingsEl;
		if (!panel) return;
		panel.empty();
		panel.createDiv({ text: "Display", cls: "fit-graph-settings-heading" });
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
			this.config = this.deps.graphConfig ? await this.deps.graphConfig.reset() : { ...OBSIDIAN_GRAPH_DEFAULTS };
		} catch (error) {
			new Notice(`Could not reset graph settings: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		this.attachmentsToggle.setValue(this.config.showAttachments);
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
			this.renderGraph(REHEAT_ALPHA);
			return;
		}
		const forcesChanged = FORCE_SLIDERS.some((key) => config[key] !== before[key]);
		if (forcesChanged && this.simulation) {
			configureForces(this.simulation, this.links, config);
			this.simulation.alpha(REHEAT_ALPHA).restart();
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

	/** First click selects a gray node; second click on the already-selected gray node imports it and updates its children. */
	private handleGrayClick(node: GraphNode): void {
		const context = this.active;
		if (!context || !node.url) return;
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
	}

	private async importGrayNode(node: GraphNode): Promise<void> {
		const context = this.active;
		const url = node.url;
		if (!context || !url || this.importingIds.has(node.id)) return;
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
			await importer();
			await this.refresh();
		} catch (error) {
			new Notice(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.importingIds.delete(node.id);
			this.updateClasses();
		}
	}

	/** Graph deletion: delete node and its children, leaving a gray `link` node in place. */
	private async deleteGraphNode(node: GraphNode): Promise<void> {
		const context = this.active;
		const targetId = node.itemId ?? node.address;
		if (!context || !targetId) return;
		try {
			if (this.deps.deleteNode) await this.deps.deleteNode(context, targetId);
			else await this.deps.backend().deleteNode(context.semester, context.subject, targetId);
			this.selectedId = null;
			await this.refresh();
		} catch (error) {
			new Notice(`Delete failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private async removeGrayNode(node: GraphNode): Promise<void> {
		const context = this.active;
		if (!context || !node.linkId) return;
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
		const menu = new Menu();
		if (node.path) {
			menu.addItem((item) => item.setTitle("Open study note").setIcon("file-text").onClick(() => void this.openNote(node)));
		}
		if (node.url) {
			menu.addItem((item) => item.setTitle("Open source URL").setIcon("external-link").onClick(() => this.openExternal(node)));
		}
		if (this.active && (node.itemId || node.address)) {
			menu.addItem((item) =>
				item
					.setTitle("Delete node (keep link)")
					.setIcon("unlink")
					.onClick(() => void this.deleteGraphNode(node)),
			);
		}
		menu.showAtMouseEvent(event);
	}

	private externalMenu(event: MouseEvent, node: GraphNode): void {
		const url = node.url;
		if (url === undefined) return;
		event.preventDefault();
		const menu = new Menu();
		const context = this.active;
		if (context && (this.deps.importNode || this.deps.importLinks)) {
			menu.addItem((item) =>
				item
					.setTitle("Import node & children")
					.setIcon("download")
					.onClick(() => void this.importGrayNode(node)),
			);
		}
		menu.addItem((item) => item.setTitle("Open in browser").setIcon("external-link").onClick(() => this.openExternal(node)));
		if (context && node.linkId) {
			menu.addItem((item) =>
				item
					.setTitle("Remove link completely")
					.setIcon("trash-2")
					.onClick(() => void this.removeGrayNode(node)),
			);
		}
		menu.showAtMouseEvent(event);
	}

	private fit(): void {
		if (!this.layout) return;
		const { width, height } = this.canvasSize();
		if (width === 0 || height === 0) return;
		this.fitPending = false;
		const size = this.config.nodeSizeMultiplier;
		const placed = this.simNodes.map((s) => ({ ...s.node, x: s.x, y: s.y, r: s.node.r * size }));
		this.setViewport(fitViewport(boundsOf(placed), width, height));
	}

	private zoomBy(factor: number): void {
		const { width, height } = this.canvasSize();
		this.fitPending = false;
		this.setViewport(zoomAt(this.viewport, factor, width / 2, height / 2));
	}

	private setViewport(viewport: Viewport): void {
		this.viewport = viewport;
		this.worldEl?.setAttribute("transform", `translate(${viewport.tx} ${viewport.ty}) scale(${viewport.scale})`);
		this.zoomLabelEl.setText(`${zoomPercent(viewport)}%`);
		this.updateLabelOpacity();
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

	private stopSimulation(): void {
		this.simulation?.on("tick", null).stop();
		this.simulation = null;
		this.drag = null;
	}

	private clearCanvas(): void {
		this.stopSimulation();
		this.svgEl?.remove();
		this.svgEl = null;
		this.worldEl = null;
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
	 * Rebuild the SVG and the simulation. A subject seen for the first time is mostly settled
	 * synchronously (so Fit sees its shape) and animates the rest; otherwise nodes keep their
	 * positions and the simulation is reheated by `reheat` (more when nodes were added).
	 */
	private renderGraph(reheat: number): void {
		const layout = this.layout;
		if (!layout) return;
		this.clearCanvas();

		const nodes = seedNodes(layout, this.visibleNodes(), this.positions);
		const known = nodes.filter((n) => this.positions.has(n.id)).length;
		const { simulation, links } = createSimulation(nodes, layout.edges, this.config);
		this.simulation = simulation;
		this.simNodes = nodes;
		this.links = links;
		this.neighbours = neighbourMap(links);
		for (const node of nodes) this.positions.set(node.id, node);

		const svg = svgEl(this.canvasEl, "svg", { role: "group", "aria-label": "Study graph" }, "fit-graph-svg");
		this.svgEl = svg;
		if (this.config.showArrow) {
			const marker = svgEl(svgEl(svg, "defs"), "marker", {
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
		const edgesLayer = svgEl(this.worldEl, "g", {}, "fit-graph-edges");
		const nodesLayer = svgEl(this.worldEl, "g", {}, "fit-graph-nodes");
		for (const link of links) {
			const line = svgEl(edgesLayer, "line", {}, "fit-graph-edge");
			if (this.config.showArrow) line.setAttribute("marker-end", `url(#${this.arrowId})`);
			this.edgeEls.set(link.id, line);
		}
		for (const node of nodes) this.nodeEls.set(node.id, this.renderNode(nodesLayer, node));

		simulation.on("tick", () => this.updatePositions());
		if (known === 0) simulation.tick(WARMUP_TICKS);
		this.updatePositions();
		this.updateClasses();
		this.attachPanZoom(svg);
		if (layout.nodes.length === 1) {
			this.overlayEl.createDiv({ text: "No sections or items in this subject yet.", cls: "fit-graph-message" });
		}
		if (this.fitPending) this.fit();
		else this.setViewport(this.viewport);
		const alpha = known === 0 ? simulation.alpha() : known < nodes.length ? Math.max(reheat, REHEAT_ALPHA) : reheat;
		if (alpha > simulation.alphaMin()) simulation.alpha(alpha).restart();
	}

	private updatePositions(): void {
		const size = this.config.nodeSizeMultiplier;
		const arrowGap = this.config.showArrow ? 2 : 0;
		for (const node of this.simNodes) {
			this.nodeEls.get(node.id)?.setAttribute("transform", `translate(${coord(node.x)} ${coord(node.y)})`);
		}
		for (const link of this.links) {
			const line = this.edgeEls.get(link.id);
			if (!line) continue;
			const from = link.source as SimNode;
			const to = link.target as SimNode;
			const segment = edgeSegment(from, from.node.r * size, to, to.node.r * size + arrowGap);
			if (!segment) {
				line.setAttribute("visibility", "hidden");
				continue;
			}
			line.setAttribute("visibility", "visible");
			line.setAttribute("x1", coord(segment.x1));
			line.setAttribute("y1", coord(segment.y1));
			line.setAttribute("x2", coord(segment.x2));
			line.setAttribute("y2", coord(segment.y2));
		}
	}

	private updateClasses(): void {
		for (const sim of this.simNodes) {
			const el = this.nodeEls.get(sim.id);
			if (!el) continue;
			el.toggleClass("is-dim", !matchesFilter(sim.node, this.filter));
			el.toggleClass("is-selected", sim.id === this.selectedId);
			el.toggleClass("is-importing", this.importingIds.has(sim.id));
		}
	}

	private setHover(id: string | null): void {
		if (this.hoverId === id) return;
		this.hoverId = id;
		const lit = id === null ? null : (this.neighbours.get(id) ?? new Set<string>());
		this.svgEl?.toggleClass("is-hovering", id !== null);
		for (const [nodeId, el] of this.nodeEls) el.toggleClass("is-highlight", nodeId === id || (lit?.has(nodeId) ?? false));
		for (const link of this.links) {
			this.edgeEls.get(link.id)?.toggleClass("is-highlight", id !== null && (link.from === id || link.to === id));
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
		const group = svgEl(parent, "g", {}, classes.join(" "));
		svgEl(group, "title").textContent = this.nodeTooltip(node);

		if (node.kind === "item") {
			group.setAttribute("tabindex", "0");
			group.setAttribute("role", "button");
			group.setAttribute("aria-label", this.nodeTooltip(node));
			svgEl(group, "circle", { r: r + SELECTION_RING_GAP }, "fit-graph-ring");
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
			svgEl(group, "circle", { r: r + SELECTION_RING_GAP }, "fit-graph-ring");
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
			group.setAttribute("tabindex", "0");
			group.setAttribute("role", "button");
			group.setAttribute("aria-label", this.nodeTooltip(node));
			group.addEventListener("click", () => {
				if (!this.suppressClick) void this.openSection(node, false);
			});
			group.addEventListener("dblclick", () => void this.openSection(node, true));
			group.addEventListener("keydown", (event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					void this.openSection(node, false);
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
			svgEl(group, "rect", { x: -r, y: -r, width: r * 2, height: r * 2, rx: SECTION_CORNER }, "fit-graph-body");
		} else if (shape === "square") {
			const side = r * 0.9;
			svgEl(group, "rect", { x: -side, y: -side, width: side * 2, height: side * 2, rx: r * 0.25 }, "fit-graph-body");
		} else if (shape === "diamond") {
			svgEl(group, "polygon", { points: `0,${-r} ${r},0 0,${r} ${-r},0` }, "fit-graph-body");
		} else {
			svgEl(group, "circle", { r }, "fit-graph-body");
		}

		if (node.kind === "course") {
			svgEl(group, "text", { y: 0 }, "fit-graph-hub-text").textContent = node.label;
		} else if ((node.kind === "item" || node.kind === "external") && node.type !== undefined) {
			this.renderTypeIcon(group, node.type, r);
		}
		if (node.kind === "item") {
			const statusText = node.state === "done" ? "✓" : node.rating !== null ? String(node.rating) : "";
			if (statusText !== "") {
				const bx = r * 0.72;
				const by = -r * 0.72;
				const pill = svgEl(group, "g", { transform: `translate(${coord(bx)} ${coord(by)})` }, "fit-graph-status-pill");
				svgEl(pill, "circle", { r: 7 }, "fit-graph-status-bg");
				svgEl(pill, "text", { y: 0 }, "fit-graph-status-text").textContent = statusText;
			}
		}
		if (node.kind === "section" || node.kind === "item" || node.kind === "external") {
			svgEl(group, "text", { y: r + LABEL_OFFSET }, "fit-graph-label").textContent = node.label;
		}
		return group;
	}

	private startDrag(event: PointerEvent, sim: SimNode, group: SVGGElement): void {
		// Keep the canvas from panning while a node is grabbed.
		event.stopPropagation();
		if (event.button !== 0) return;
		this.suppressClick = false;
		this.drag = { id: sim.id, x: event.clientX, y: event.clientY, moved: false };
		group.setPointerCapture(event.pointerId);
	}

	private moveDrag(event: PointerEvent, sim: SimNode, group: SVGGElement): void {
		const drag = this.drag;
		if (!drag || drag.id !== sim.id) return;
		if (!drag.moved) {
			if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_THRESHOLD) return;
			drag.moved = true;
			group.addClass("is-dragging");
			this.simulation?.alphaTarget(DRAG_ALPHA_TARGET).restart();
		}
		const point = this.toWorld(event);
		sim.fx = point.x;
		sim.fy = point.y;
	}

	private endDrag(event: PointerEvent, sim: SimNode, group: SVGGElement): void {
		const drag = this.drag;
		if (!drag || drag.id !== sim.id) return;
		this.drag = null;
		if (group.hasPointerCapture(event.pointerId)) group.releasePointerCapture(event.pointerId);
		if (!drag.moved) return;
		this.suppressClick = true;
		group.removeClass("is-dragging");
		sim.fx = null;
		sim.fy = null;
		this.simulation?.alphaTarget(0);
		if (!group.matches(":hover")) this.setHover(null);
	}

	private nodeTooltip(node: GraphNode): string {
		if (node.kind !== "item") return node.title;
		const rating = node.rating === null ? "unrated" : `rating ${node.rating}`;
		return `${node.title} - ${rating}, ${node.state ?? "not done"}`;
	}

	private select(node: GraphNode): void {
		const context = this.active;
		if (!context || node.kind !== "item" || !node.section || !node.address) return;
		this.selectedId = node.id;
		this.updateClasses();
		this.deps.onSelect({ ...context, section: node.section, address: node.address });
	}

	private async openNote(node: GraphNode): Promise<void> {
		if (!this.data || !node.path) {
			new Notice("This item has no study note.");
			return;
		}
		const absolute = notePath(this.data.subject.folder, node.path);
		if (this.deps.openNote) {
			await this.deps.openNote(absolute);
			return;
		}
		await openVaultNote(this.app, absolute);
	}

	/** Click: a section's hub, or where a resolved page was found; double click: the page itself. */
	private async openSection(node: GraphNode, double: boolean): Promise<void> {
		if (!this.data || !this.layout) return;
		const target = sectionTarget(node, new Map(this.layout.nodes.map((n) => [n.id, n])), double);
		if (target === null) {
			new Notice("This section has no note to open.");
			return;
		}
		const absolute = notePath(this.data.subject.folder, target.path);
		if (this.deps.openNote) {
			await this.deps.openNote(absolute);
			return;
		}
		await openVaultNote(this.app, absolute, target);
	}

	private attachPanZoom(svg: SVGSVGElement): void {
		let drag: { x: number; y: number; tx: number; ty: number } | null = null;
		svg.addEventListener("pointerdown", (event) => {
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
				const rect = svg.getBoundingClientRect();
				this.fitPending = false;
				const factor = Math.exp(-event.deltaY * WHEEL_ZOOM_SPEED);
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
