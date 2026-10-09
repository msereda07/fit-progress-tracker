import {
	DropdownComponent,
	FileSystemAdapter,
	ItemView,
	Notice,
	Plugin,
	TFile,
	ToggleComponent,
	ViewStateResult,
	WorkspaceLeaf,
	setIcon,
} from "obsidian";
import type { App } from "obsidian";
import { Backend, BackendError } from "../backend";
import type { ListItemsResult } from "../contract";
import {
	GraphFilter,
	GraphLayout,
	GraphNode,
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

export const VIEW_TYPE_GRAPH = "fit-tracker-graph";

const SVG_NS = "http://www.w3.org/2000/svg";
const SELECTION_RING_GAP = 8;
const SECTION_CORNER = 9;
const LABEL_OFFSET = 16;

export interface GraphContext {
	semester: string;
	subject: string;
}

/** Payload for the inspector: everything `Backend.rate/setDone/addSubtask` needs. */
export interface GraphSelection extends GraphContext {
	section: string;
	address: string;
}

export interface GraphDeps {
	backend(): Backend;
	/** Subject to show when the view carries no state of its own (e.g. the subjects panel selection). */
	context(): GraphContext | null | Promise<GraphContext | null>;
	/** Called on a single click of an item node. */
	onSelect(selection: GraphSelection): void;
	onSubjectChange?(): void;
	/** Open a note given its absolute path. Defaults to opening the matching vault file. */
	openNote?(absolutePath: string): void | Promise<void>;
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

/** Main-pane study map: course hub -> section hubs -> items -> attachments, from list-items. */
export class GraphView extends ItemView {
	private readonly deps: GraphDeps;
	private subjectRef: GraphContext | null = null;
	private data: ListItemsResult | null = null;
	private layout: GraphLayout | null = null;
	private active: GraphContext | null = null;
	private filter: GraphFilter = "all";
	private showAttachments = false;
	private selectedId: string | null = null;
	private viewport: Viewport = { scale: 1, tx: 0, ty: 0 };
	private fitPending = true;
	private loading = 0;

	private subtitleEl!: HTMLElement;
	private subjectDropdown!: DropdownComponent;
	private canvasEl!: HTMLElement;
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
		this.buildShell();
		await this.refresh();
	}

	async onClose(): Promise<void> {
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.contentEl.empty();
	}

	/** Show a specific subject; the next load fits the graph into the canvas. */
	async setSubject(context: GraphContext): Promise<void> {
		this.subjectRef = context;
		this.fitPending = true;
		this.selectedId = null;
		await this.refresh();
		this.app.workspace.requestSaveLayout();
	}

	/** Highlight an item selected elsewhere (e.g. in the inspector) without calling onSelect. */
	selectAddress(section: string, address: string): void {
		const node = this.layout?.nodes.find((n) => n.kind === "item" && n.section === section && n.address === address);
		this.selectedId = node?.id ?? null;
		this.renderGraph();
	}

	/** Re-read the TOML-backed snapshot and redraw, keeping zoom, filter and selection. */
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
			const [subjects, data] = await Promise.all([
				backend.listSubjects(context.semester),
				backend.listItems(context.semester, context.subject),
			]);
			if (token !== this.loading) return;
			if (!this.active || this.active.semester !== context.semester || this.active.subject !== context.subject) {
				this.fitPending = true;
				this.selectedId = null;
				this.deps.onSubjectChange?.();
			}
			this.active = context;
			this.subjectDropdown.selectEl.empty();
			for (const subject of subjects) {
				this.subjectDropdown.addOption(subject.code, `${subject.code} - ${subject.title}`);
			}
			this.subjectDropdown.setValue(context.subject).setDisabled(subjects.length === 0);
			this.data = data;
			this.layout = buildGraphLayout(data);
			if (this.selectedId && !this.layout.nodes.some((n) => n.id === this.selectedId)) this.selectedId = null;
			this.subtitleEl.setText(`${data.subject.code} / ${data.subject.title}`);
			this.renderGraph();
		} catch (error) {
			if (token !== this.loading) return;
			this.showError(error);
		}
	}

	private buildShell(): void {
		const root = this.contentEl;
		root.empty();
		root.addClass("fit-graph");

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
				this.renderGraph();
			});

		const controls = root.createDiv({ cls: "fit-graph-controls" });
		const chips = controls.createDiv({ cls: "fit-graph-chips" });
		chips.createSpan({ text: "Size: Rating 1–10", cls: "fit-graph-chip is-active" });
		chips.createSpan({ text: "Colour: Completion", cls: "fit-graph-chip" });
		const attachments = controls.createDiv({ cls: "fit-graph-attachments" });
		attachments.createSpan({ text: "Attachments", cls: "fit-graph-chip" });
		new ToggleComponent(attachments).setValue(this.showAttachments).onChange((value) => {
			this.showAttachments = value;
			this.renderGraph();
		});

		this.canvasEl = root.createDiv({ cls: "fit-graph-canvas" });
		this.overlayEl = this.canvasEl.createDiv({ cls: "fit-graph-overlay" });

		const legend = root.createDiv({ cls: "fit-graph-legend" });
		const keys = legend.createDiv({ cls: "fit-graph-legend-row" });
		for (const entry of LEGEND) {
			const key = keys.createDiv({ cls: "fit-graph-key" });
			key.createSpan({ cls: `fit-graph-swatch ${entry.cls}` });
			key.createSpan({ text: entry.text });
		}
		const footer = legend.createDiv({ cls: "fit-graph-legend-row is-footer" });
		footer.createSpan({ text: "Select a node to rate it or open its study note.", cls: "fit-graph-hint" });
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

	private canvasSize(): { width: number; height: number } {
		return { width: this.canvasEl.clientWidth, height: this.canvasEl.clientHeight };
	}

	private visibleNodes(): GraphNode[] {
		return (this.layout?.nodes ?? []).filter((n) => this.showAttachments || n.kind !== "attachment");
	}

	private fit(): void {
		if (!this.layout) return;
		const { width, height } = this.canvasSize();
		if (width === 0 || height === 0) return;
		this.fitPending = false;
		this.setViewport(fitViewport(boundsOf(this.visibleNodes()), width, height));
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
	}

	private clearCanvas(): void {
		this.svgEl?.remove();
		this.svgEl = null;
		this.worldEl = null;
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

	private renderGraph(): void {
		const layout = this.layout;
		if (!layout) return;
		this.clearCanvas();

		const svg = svgEl(this.canvasEl, "svg", { role: "group", "aria-label": "Study graph" }, "fit-graph-svg");
		this.svgEl = svg;
		this.worldEl = svgEl(svg, "g", {}, "fit-graph-world");
		const edges = svgEl(this.worldEl, "g", {}, "fit-graph-edges");
		const nodesLayer = svgEl(this.worldEl, "g", {}, "fit-graph-nodes");

		const byId = new Map(layout.nodes.map((n) => [n.id, n]));
		for (const edge of layout.edges) {
			const from = byId.get(edge.from);
			const to = byId.get(edge.to);
			if (!from || !to) continue;
			if (!this.showAttachments && to.kind === "attachment") continue;
			svgEl(edges, "line", { x1: from.x, y1: from.y, x2: to.x, y2: to.y }, "fit-graph-edge");
		}
		for (const node of this.visibleNodes()) this.renderNode(nodesLayer, node);

		this.attachPanZoom(svg);
		this.overlayEl.empty();
		if (layout.nodes.length === 1) {
			this.overlayEl.createDiv({ text: "No sections or items in this subject yet.", cls: "fit-graph-message" });
		}
		if (this.fitPending) this.fit();
		else this.setViewport(this.viewport);
	}

	private renderNode(parent: Element, node: GraphNode): void {
		const classes = ["fit-graph-node", `is-${node.kind}`, `is-${node.tone}`];
		if (node.dashed) classes.push("is-dashed");
		if (!matchesFilter(node, this.filter)) classes.push("is-dim");
		if (node.id === this.selectedId) classes.push("is-selected");
		const group = svgEl(parent, "g", { transform: `translate(${node.x} ${node.y})` }, classes.join(" "));
		svgEl(group, "title").textContent = this.nodeTooltip(node);

		if (node.kind === "item") {
			group.setAttribute("tabindex", "0");
			group.setAttribute("role", "button");
			group.setAttribute("aria-label", this.nodeTooltip(node));
			svgEl(group, "circle", { r: node.r + SELECTION_RING_GAP }, "fit-graph-ring");
			group.addEventListener("click", () => this.select(node));
			group.addEventListener("dblclick", () => void this.openNote(node));
			group.addEventListener("keydown", (event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					this.select(node);
				}
			});
		}
		group.addEventListener("pointerdown", (event) => event.stopPropagation());

		if (node.kind === "section") {
			svgEl(
				group,
				"rect",
				{ x: -node.r, y: -node.r, width: node.r * 2, height: node.r * 2, rx: SECTION_CORNER },
				"fit-graph-body",
			);
		} else {
			svgEl(group, "circle", { r: node.r }, "fit-graph-body");
		}

		if (node.kind === "course") {
			svgEl(group, "text", { y: 0 }, "fit-graph-hub-text").textContent = node.label;
		} else if (node.kind === "item") {
			const inner = node.state === "done" ? "✓" : node.rating !== null ? String(node.rating) : "";
			if (inner) svgEl(group, "text", { y: 0 }, "fit-graph-node-text").textContent = inner;
		}
		if (node.kind === "section" || node.kind === "item") {
			svgEl(group, "text", { y: node.r + LABEL_OFFSET }, "fit-graph-label").textContent = node.label;
		}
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
		this.renderGraph();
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
				const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
				this.fitPending = false;
				this.setViewport(zoomAt(this.viewport, factor, event.clientX - rect.left, event.clientY - rect.top));
			},
			{ passive: false },
		);
	}
}

async function openVaultNote(app: App, absolute: string): Promise<void> {
	const adapter = app.vault.adapter;
	const base = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : "";
	const relative = toVaultPath(absolute, base);
	const file = app.vault.getAbstractFileByPath(relative);
	if (file instanceof TFile) {
		await app.workspace.getLeaf(false).openFile(file);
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

