import { FileSystemAdapter, ItemView, Notice, normalizePath, setIcon, SliderComponent, TFile, ToggleComponent } from "obsidian";
import type { Plugin, ViewStateResult, WorkspaceLeaf } from "obsidian";
import type { Backend } from "../backend";
import type { PageCounts } from "../page-count";
import { openInObsidianBrowser } from "./browser";
import {
	addSubtaskMutation,
	applyMutation,
	describeError,
	doneMutation,
	panelModel,
	rateMutation,
	removeItemMutation,
	vaultRelativePath,
	type ErrorModel,
	type FolderModel,
	type InspectorSnapshot,
	type ItemModel,
	type LinkModel,
	type Mutation,
	type PanelModel,
	type Selection,
	type SummaryModel,
} from "./inspector-model";

export const VIEW_TYPE_INSPECTOR = "fit-tracker-inspector";
export type { Selection } from "./inspector-model";

export interface InspectorDeps {
	backend(): Backend;
	openGraph?(semester: string, subject: string): Promise<void> | void;
	/** Open a subject-relative file (study note or PDF). Default: open it in the vault if it lives there. */
	openFile?(subjectFolder: string, path: string): Promise<void> | void;
	/** Open an external URL in Obsidian's browser. Default: Obsidian Web Viewer or window.open. */
	openUrl?(url: string): void | Promise<void>;
	/** Shown as the settings icon in the header when provided. */
	openSettings?(): void;
	/** Import a gray/unfetched link node and update its children. */
	importNode?(context: { semester: string; subject: string }, target: { url: string; parentId: string | null }): Promise<void>;
	/** Asked before an item is removed; false keeps it. */
	confirmDelete?(context: { semester: string; subject: string }, itemId: string): Promise<boolean>;
	/** Download files of a shared list that are not here, also deleted ones (paths as in `SharedDeleted`). */
	downloadDeleted?(context: { semester: string; subject: string }, paths: string[]): Promise<void>;
	/** Page counts of documents, which suggest a rating for an unrated item. */
	pages?: PageCounts;
	/** Reads a subject's list. Default: from the backend, which knows only what is downloaded. */
	listItems?(semester: string, subject: string): Promise<InspectorSnapshot>;
}

export interface InspectorHandle {
	/** Reveal the inspector in the right sidebar (created on demand). */
	reveal(): Promise<InspectorView | null>;
	/** Reveal the inspector and select an item; this is the API the study graph drives. */
	select(selection: Selection | null): Promise<void>;
}

const TABS = { details: "Details", assistant: "Assistant" };
type Tab = keyof typeof TABS;

/** The panel beside the map, notes and PDFs: what is selected, and later the AI chat. */
export class InspectorView extends ItemView {
	private readonly deps: InspectorDeps;
	private tab: Tab = "details";
	private tabEl: HTMLElement | null = null;
	private selection: Selection | null = null;
	private snapshot: InspectorSnapshot | null = null;
	private error: ErrorModel | null = null;
	private loadError: ErrorModel | null = null;
	private busy = false;
	/** Downloading deleted files again; other items stay editable meanwhile. */
	private downloading = false;
	private addingSubtask = false;
	/** The user moved the slider and did not rate yet. */
	private sliderMoved = false;
	private loading = 0;

	constructor(leaf: WorkspaceLeaf, deps: InspectorDeps) {
		super(leaf);
		this.deps = deps;
	}

	getViewType(): string {
		return VIEW_TYPE_INSPECTOR;
	}

	getDisplayText(): string {
		return "FIT Tracker";
	}

	getIcon(): string {
		return "graduation-cap";
	}

	getState(): Record<string, unknown> {
		return { tab: this.tab };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		this.tab = (state as { tab?: unknown } | null)?.tab === "assistant" ? "assistant" : "details";
		this.render();
		await super.setState(state, result);
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("fit-tracker", "fit-inspector");
		this.render();
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}

	/** Select an item (or clear with null) and re-read its subject. */
	async setSelection(selection: Selection | null): Promise<void> {
		const subjectChanged =
			!this.selection ||
			!selection ||
			this.selection.semester !== selection.semester ||
			this.selection.subject !== selection.subject;
		this.selection = selection;
		if (selection) this.tab = "details";
		this.error = null;
		this.addingSubtask = false;
		this.sliderMoved = false;
		if (subjectChanged) this.snapshot = null;
		await this.reload();
	}

	/** Re-read the selected subject from the CLI. */
	async reload(): Promise<void> {
		const token = ++this.loading;
		const selection = this.selection;
		this.loadError = null;
		if (!selection) {
			this.snapshot = null;
			this.render();
			return;
		}
		this.render();
		try {
			const snapshot = await this.read(selection);
			if (token !== this.loading) return;
			this.snapshot = snapshot;
		} catch (error) {
			if (token !== this.loading) return;
			this.snapshot = null;
			this.loadError = describeError(error);
		}
		this.render();
		await this.countPages();
	}

	private read({ semester, subject }: Selection): Promise<InspectorSnapshot> {
		return this.deps.listItems ? this.deps.listItems(semester, subject) : this.deps.backend().listItems(semester, subject);
	}

	private model(): PanelModel {
		return panelModel(this.snapshot, this.selection, new Date(), (files) => this.deps.pages?.total(files) ?? null);
	}

	/** Counts the pages of the selected item when the graph did not do it yet, and shows them. */
	private async countPages(): Promise<void> {
		const before = this.model();
		if (!this.deps.pages || before.state !== "item") return;
		const token = this.loading;
		await this.deps.pages.count(before.item.files);
		const now = this.model();
		if (token !== this.loading || now.state !== "item" || now.item.pagesLabel === before.item.pagesLabel) return;
		// Never move a slider or empty a field that is in use; the next redraw shows the pages.
		if (!this.sliderMoved && !this.addingSubtask) this.render();
	}

	private async mutate(mutation: Mutation): Promise<void> {
		const selection = this.selection;
		if (!selection || this.busy) return;
		this.busy = true;
		this.error = null;
		const token = ++this.loading;
		this.render();
		try {
			const snapshot = await applyMutation(this.deps.backend(), selection, mutation);
			if (token === this.loading) this.snapshot = snapshot;
			this.addingSubtask = false;
		} catch (error) {
			this.error = describeError(error);
			try {
				const snapshot = await this.read(selection);
				if (token === this.loading) this.snapshot = snapshot;
			} catch {
				// keep the previous snapshot; the write error above is the one to show
			}
		} finally {
			this.busy = false;
			this.render();
		}
	}

	// ---- rendering ----

	private render(): void {
		const root = this.contentEl;
		root.empty();

		const header = root.createDiv({ cls: "fit-inspector-header" });
		const tabs = header.createDiv({ cls: "fit-inspector-tabs", attr: { role: "tablist" } });
		for (const [id, text] of Object.entries(TABS) as [Tab, string][]) {
			const tab = tabs.createEl("button", {
				text,
				cls: "fit-inspector-tab",
				attr: { type: "button", role: "tab", "aria-selected": String(id === this.tab) },
			});
			if (id === this.tab) this.tabEl = tab;
			tab.addEventListener("click", () => {
				this.tab = id;
				this.render();
				this.tabEl?.focus();
				this.app.workspace.requestSaveLayout();
			});
		}
		if (this.deps.openSettings) {
			const settings = header.createEl("button", {
				cls: "clickable-icon fit-inspector-icon-button",
				attr: { "aria-label": "FIT Tracker settings" },
			});
			setIcon(settings, "settings-2");
			settings.addEventListener("click", () => this.deps.openSettings?.());
		}

		// The chat goes here. No input until there is one that answers.
		if (this.tab === "assistant") {
			const section = root.createDiv({ cls: "fit-inspector-section" });
			section.createDiv({ text: "The AI chat will be here in a later version.", cls: "fit-inspector-muted" });
			return;
		}

		if (this.loadError) {
			this.renderError(root, this.loadError);
			return;
		}

		const model = this.model();
		if (model.summary) this.renderSummary(root, model.summary);
		if (model.state === "item") {
			this.renderItem(root, model.item);
			this.renderSubtasks(root, model.item);
			this.renderActions(root, model.item);
		} else if (model.state === "link") {
			this.renderLink(root, model.link);
		} else if (model.state === "folder") {
			this.renderFolder(root, model.folder);
		} else {
			const section = root.createDiv({ cls: "fit-inspector-section" });
			const hint = this.selection && !this.snapshot ? "Loading..." : model.message;
			section.createDiv({ text: hint, cls: "fit-inspector-muted" });
		}
		if (this.error) this.renderError(root, this.error);
		if (model.summary) this.renderFooter(root, model.summary);
	}

	private renderSummary(root: HTMLElement, summary: SummaryModel): void {
		const section = root.createDiv({ cls: "fit-inspector-section fit-inspector-summary" });
		section.createDiv({ text: summary.semesterLabel, cls: "fit-inspector-small fit-inspector-muted" });

		const heading = this.deps.openGraph
			? section.createEl("button", {
				cls: "fit-inspector-heading fit-inspector-subject-link",
				attr: { type: "button", "aria-label": `Open ${summary.code} on the study map` },
			})
			: section.createDiv({ cls: "fit-inspector-heading" });
		heading.createSpan({ text: summary.code, cls: "fit-inspector-code" });
		heading.createSpan({ text: summary.title, cls: "fit-inspector-subject-title" });
		const selection = this.selection;
		if (selection && this.deps.openGraph) {
			heading.addEventListener("click", () => {
				void this.deps.openGraph?.(selection.semester, selection.subject);
			});
		}

		const progressRow = section.createDiv({ cls: "fit-inspector-row" });
		progressRow.createSpan({ text: "Rated progress" });
		progressRow.createSpan({ text: summary.percentLabel, cls: "fit-inspector-strong" });
		const bar = section.createDiv({
			cls: "fit-inspector-bar",
			attr: { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": "Rated progress" },
		});
		if (summary.percent !== null) bar.setAttr("aria-valuenow", String(summary.percent));
		bar.createDiv({ cls: "fit-inspector-bar-fill" }).style.setProperty("--fit-fill", `${summary.barPercent}%`);

		if (summary.unratedNote) {
			section.createDiv({ text: summary.unratedNote, cls: "fit-inspector-small fit-inspector-attention" });
		}

		if (summary.localUpdate === null) return;
		const update = section.createDiv({
			cls: `fit-inspector-small fit-inspector-muted fit-inspector-update is-${summary.localUpdate.kind}`,
		});
		setIcon(update.createSpan({ cls: "fit-inspector-update-icon" }), "clock");
		update.createSpan({ text: summary.localUpdate.label });
	}

	private renderItem(root: HTMLElement, item: ItemModel): void {
		const section = root.createDiv({ cls: "fit-inspector-section fit-inspector-item" });
		const titles = section.createDiv({ cls: "fit-inspector-titles" });
		const meta = titles.createDiv({ cls: "fit-inspector-row" });
		meta.createSpan({ text: item.breadcrumb, cls: "fit-inspector-small fit-inspector-muted" });
		const typePill = meta.createSpan({ cls: "fit-inspector-type-pill fit-inspector-small fit-inspector-muted" });
		setIcon(typePill.createSpan({ cls: "fit-inspector-type-icon" }), item.icon);
		typePill.createSpan({ text: item.typeLabel });
		titles.createDiv({ text: item.title, cls: "fit-inspector-item-title" });
		if (item.attention.missing) {
			titles.createDiv({ text: "Local file missing", cls: "fit-inspector-attention", attr: { role: "status" } });
		}
		if (item.attention.recoveryAvailable) {
			titles.createDiv({ text: "Re-import this course to recover missing material.", cls: "fit-inspector-small fit-inspector-muted" });
		}
		if (item.attention.pendingReviews > 0) {
			titles.createDiv({
				text: `${item.attention.pendingReviews} pending review${item.attention.pendingReviews === 1 ? "" : "s"} - local edits preserved`,
				cls: "fit-inspector-attention",
				attr: { role: "status" },
			});
		}
		if (item.attention.failedAttachments > 0) {
			titles.createDiv({
				text: `${item.attention.failedAttachments} attachment${item.attention.failedAttachments === 1 ? "" : "s"} need attention`,
				cls: "fit-inspector-attention",
			});
		}

		const rating = section.createDiv({ cls: "fit-inspector-rating" });
		const ratingHead = rating.createDiv({ cls: "fit-inspector-row" });
		ratingHead.createSpan({ text: "Complexity rating" });
		const value = ratingHead.createSpan({
			text: item.ratingLabel,
			cls: `fit-inspector-small fit-inspector-rating-value${item.unrated ? " is-unrated" : ""}`,
		});

		const sliderRow = rating.createDiv({ cls: "fit-inspector-slider-row" });
		sliderRow.createSpan({ text: String(item.slider.min), cls: "fit-inspector-small fit-inspector-muted" });
		const slider = new SliderComponent(sliderRow)
			.setLimits(item.slider.min, item.slider.max, 1)
			.setValue(item.slider.value)
			.setDisabled(this.busy);
		slider.sliderEl.addClass("fit-inspector-slider");
		slider.sliderEl.toggleClass("is-unrated", item.unrated);
		slider.sliderEl.setAttr("aria-label", "Complexity rating");
		slider.sliderEl.style.setProperty("--fit-fill", `${item.slider.fill * 100}%`);
		sliderRow.createSpan({ text: String(item.slider.max), cls: "fit-inspector-small fit-inspector-muted" });

		// Live preview while dragging; the write happens once on release.
		slider.sliderEl.addEventListener("input", () => {
			this.sliderMoved = true;
			const current = Number(slider.sliderEl.value);
			const fill = (current - item.slider.min) / (item.slider.max - item.slider.min);
			slider.sliderEl.style.setProperty("--fit-fill", `${fill * 100}%`);
			value.setText(`${current} / ${item.slider.max}`);
			value.removeClass("is-unrated");
		});
		slider.sliderEl.addEventListener("change", () => {
			this.sliderMoved = false;
			void this.mutate(rateMutation(item.ref, Number(slider.sliderEl.value)));
		});

		if (item.pagesLabel !== null) {
			rating.createDiv({ text: item.pagesLabel, cls: "fit-inspector-small fit-inspector-muted" });
		}

		if (item.unrated) {
			const rate = rating.createEl("button", {
				text: "Rate",
				cls: "fit-inspector-rate",
				attr: { "aria-label": `Rate ${item.title}` },
			});
			rate.disabled = this.busy;
			rate.addEventListener("click", () => {
				void this.mutate(rateMutation(item.ref, Number(slider.sliderEl.value)));
			});
		}

		const completed = section.createDiv({ cls: "fit-inspector-row fit-inspector-completed" });
		completed.createSpan({ text: "Completed" });
		const toggle = new ToggleComponent(completed)
			.setValue(item.done)
			.setDisabled(this.busy || item.doneLocked)
			.onChange((checked) => {
				void this.mutate(doneMutation(item.ref, checked));
			});
		toggle.toggleEl.setAttr("aria-label", "Completed");
		if (item.doneLocked) {
			completed.setAttr("title", "Completion follows the subtasks.");
			completed.createSpan({ text: "Follows subtasks", cls: "fit-inspector-small fit-inspector-muted" });
		}

		if (item.actions.notePath !== null) {
			const open = section.createEl("button", { cls: "mod-cta fit-inspector-open-note" });
			setIcon(open.createSpan({ cls: "fit-inspector-button-icon" }), "file-text");
			open.createSpan({ text: "Open study note" });
			open.addEventListener("click", () => void this.openFile(item.actions.notePath));
		}
	}

	private renderSubtasks(root: HTMLElement, item: ItemModel): void {
		const section = root.createDiv({ cls: "fit-inspector-section fit-inspector-subtasks" });
		const head = section.createDiv({ cls: "fit-inspector-row" });
		head.createSpan({ text: "Subtasks", cls: "fit-inspector-strong" });
		head.createSpan({ text: item.subtaskCounts.label, cls: "fit-inspector-small fit-inspector-muted" });

		const list = section.createEl("ul", { cls: "fit-inspector-subtask-list" });
		for (const sub of item.subtasks) {
			const row = list.createEl("li", { cls: `fit-inspector-subtask${sub.done ? " is-done" : ""}` });
			const label = row.createEl("label", { cls: "fit-inspector-subtask-label" });
			const box = label.createEl("input", { type: "checkbox", attr: { "aria-label": sub.title } });
			box.checked = sub.done;
			box.disabled = this.busy;
			box.addEventListener("change", () => void this.mutate(doneMutation(sub.ref, box.checked)));
			label.createSpan({ text: sub.title, cls: "fit-inspector-subtask-title" });
			row.createSpan({
				text: sub.ratingLabel,
				cls: `fit-inspector-small ${sub.rating === null ? "fit-inspector-attention" : "fit-inspector-muted"} fit-inspector-subtask-rating`,
			});
		}

		if (item.ratedSubtaskProgress) {
			section.createDiv({
				text: item.ratedSubtaskProgress.label,
				cls: "fit-inspector-small fit-inspector-muted",
			});
		}

		if (this.addingSubtask) this.renderAddSubtask(section, item);
		else {
			const add = section.createEl("button", { text: "+ Add subtask", cls: "fit-inspector-link" });
			add.disabled = this.busy;
			add.addEventListener("click", () => {
				this.addingSubtask = true;
				this.render();
				this.contentEl.querySelector<HTMLInputElement>(".fit-inspector-add-input")?.focus();
			});
		}
	}

	private renderAddSubtask(section: HTMLElement, item: ItemModel): void {
		const form = section.createDiv({ cls: "fit-inspector-add" });
		const input = form.createEl("input", {
			type: "text",
			cls: "fit-inspector-add-input",
			attr: { placeholder: "Subtask title", "aria-label": "Subtask title" },
		});
		const submit = () => {
			const mutation = addSubtaskMutation(item.ref, input.value);
			if (mutation) void this.mutate(mutation);
		};
		const cancel = () => {
			this.addingSubtask = false;
			this.render();
		};
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") submit();
			else if (event.key === "Escape") cancel();
		});
		const add = form.createEl("button", { text: "Add", cls: "mod-cta" });
		add.disabled = this.busy;
		add.addEventListener("click", submit);
		form.createEl("button", { text: "Cancel" }).addEventListener("click", cancel);
	}

	private renderActions(root: HTMLElement, item: ItemModel): void {
		const { pdfPath, moodleUrl } = item.actions;
		const actions = root.createDiv({ cls: "fit-inspector-section fit-inspector-actions-block" });
		if (pdfPath !== null || moodleUrl !== null) {
			const links = actions.createDiv({ cls: "fit-inspector-actions" });
			if (pdfPath !== null) {
				links.createEl("button", { text: "Open PDF", cls: "fit-inspector-link" }).addEventListener("click", () => {
					void this.openFile(pdfPath);
				});
			}
			if (moodleUrl !== null) {
				links
					.createEl("button", { text: "Open source URL \u2197", cls: "fit-inspector-link is-muted" })
					.addEventListener("click", () => this.openUrl(moodleUrl));
			}
		}
		const remove = actions.createEl("button", {
			cls: "fit-inspector-remove",
			attr: { "aria-label": `Remove ${item.title}` },
		});
		setIcon(remove.createSpan({ cls: "fit-inspector-button-icon" }), "trash-2");
		remove.createSpan({ text: item.shared ? "Delete local file" : "Remove item" });
		remove.disabled = this.busy;
		remove.addEventListener("click", () => void this.removeTarget(item.id));
		actions.createDiv({
			text: item.shared
				? "The file on the server stays. You can download it again from the properties of its folder."
				: "Deletes local files and deeper children, replacing this item and its first children with links.",
			cls: "fit-inspector-small fit-inspector-muted",
		});
	}

	private renderLink(root: HTMLElement, link: LinkModel): void {
		const section = root.createDiv({ cls: "fit-inspector-section fit-inspector-item" });
		const titles = section.createDiv({ cls: "fit-inspector-titles" });
		const meta = titles.createDiv({ cls: "fit-inspector-row" });
		meta.createSpan({ text: link.reasonLabel, cls: "fit-inspector-small fit-inspector-muted" });
		const typePill = meta.createSpan({ cls: "fit-inspector-type-pill fit-inspector-small fit-inspector-muted" });
		setIcon(typePill.createSpan({ cls: "fit-inspector-type-icon" }), link.icon);
		typePill.createSpan({ text: link.typeLabel });
		titles.createDiv({ text: link.title, cls: "fit-inspector-item-title" });
		titles.createDiv({
			text: link.remote === null ? link.url : [link.remote.path, link.remote.sizeLabel].filter(Boolean).join(", "),
			cls: "fit-inspector-small fit-inspector-muted fit-inspector-url",
		});

		if (this.deps.importNode) {
			const importBtn = section.createEl("button", { cls: "mod-cta fit-inspector-open-note" });
			setIcon(importBtn.createSpan({ cls: "fit-inspector-button-icon" }), "download");
			importBtn.createSpan({ text: link.remote === null ? (this.busy ? "Importing…" : "Import node") : this.busy ? "Downloading…" : "Download" });
			importBtn.disabled = this.busy;
			importBtn.addEventListener("click", () => void this.importLink(link));
		}
		if (link.remote !== null) return;

		const actions = root.createDiv({ cls: "fit-inspector-section fit-inspector-actions-block" });
		const links = actions.createDiv({ cls: "fit-inspector-actions" });
		links
			.createEl("button", { text: "Open in browser \u2197", cls: "fit-inspector-link" })
			.addEventListener("click", () => this.openUrl(link.url));

		if (link.linkId !== null) {
			const remove = actions.createEl("button", {
				cls: "fit-inspector-remove",
				attr: { "aria-label": `Remove link ${link.title}` },
			});
			setIcon(remove.createSpan({ cls: "fit-inspector-button-icon" }), "trash-2");
			remove.createSpan({ text: "Remove link completely" });
			remove.disabled = this.busy;
			remove.addEventListener("click", () => void this.removeTarget(link.linkId as string));
		}
	}

	/** A folder of shared materials: its files that are not here, never downloaded or deleted, which can be downloaded. */
	private renderFolder(root: HTMLElement, folder: FolderModel): void {
		const section = root.createDiv({ cls: "fit-inspector-section" });
		const head = section.createDiv({ cls: "fit-inspector-row" });
		head.createDiv({ text: folder.title, cls: "fit-inspector-item-title" });
		head.createSpan({ text: folder.countLabel, cls: "fit-inspector-small fit-inspector-muted" });
		const download = (parent: HTMLElement, text: string, label: string, paths: string[]): void => {
			const button = parent.createEl("button", { text, cls: "fit-inspector-link", attr: { "aria-label": label } });
			button.disabled = this.downloading || !this.deps.downloadDeleted;
			button.addEventListener("click", () => void this.downloadDeleted(paths));
		};
		const { paths, sizeLabel } = folder.remote;
		if (paths.length > 0) {
			const remoteHead = section.createDiv({ cls: "fit-inspector-row" });
			remoteHead.createSpan({ text: `On Nextcloud, not downloaded (${paths.length})`, cls: "fit-inspector-strong" });
			remoteHead.createSpan({ text: sizeLabel, cls: "fit-inspector-small fit-inspector-muted" });
			download(remoteHead, this.downloading ? "Downloading\u2026" : "Download", "Download all files of this folder that are only on Nextcloud", paths);
		}
		if (folder.deleted.length === 0) {
			section.createDiv({ text: "No deleted files.", cls: "fit-inspector-muted" });
			return;
		}
		const deletedHead = section.createDiv({ cls: "fit-inspector-row" });
		deletedHead.createSpan({ text: `Deleted files (${folder.deleted.length})`, cls: "fit-inspector-strong" });
		download(deletedHead, this.downloading ? "Downloading\u2026" : "Download all", "Download all deleted files", folder.deleted.map(({ path }) => path));
		const list = section.createEl("ul", { cls: "fit-inspector-deleted" });
		for (const file of folder.deleted) {
			const row = list.createEl("li", { cls: "fit-inspector-row" });
			row.createSpan({ text: file.name, cls: "fit-inspector-deleted-name", attr: { title: file.path } });
			row.createSpan({ text: file.sizeLabel, cls: "fit-inspector-small fit-inspector-muted" });
			download(row, "Download", `Download ${file.name}`, [file.path]);
		}
	}

	/** The dependency re-reads the open views when it is done, this one included. */
	private async downloadDeleted(paths: string[]): Promise<void> {
		const selection = this.selection;
		if (!selection || !this.deps.downloadDeleted || this.downloading) return;
		this.downloading = true;
		this.error = null;
		this.render();
		try {
			await this.deps.downloadDeleted({ semester: selection.semester, subject: selection.subject }, paths);
		} catch (error) {
			this.error = describeError(error);
		} finally {
			this.downloading = false;
			this.render();
		}
	}

	private async removeTarget(targetId: string): Promise<void> {
		const selection = this.selection;
		if (!selection || this.busy) return;
		try {
			if (this.deps.confirmDelete && !(await this.deps.confirmDelete(selection, targetId))) return;
		} catch (error) {
			this.error = describeError(error);
			this.render();
			return;
		}
		// The dialog may have been open for a while; never delete from a selection made meanwhile.
		if (this.selection === selection) await this.mutate(removeItemMutation(targetId));
	}

	private async importLink(link: LinkModel): Promise<void> {
		const selection = this.selection;
		if (!selection || !this.deps.importNode || this.busy) return;
		this.busy = true;
		this.error = null;
		this.render();
		try {
			await this.deps.importNode(
				{ semester: selection.semester, subject: selection.subject },
				{ url: link.url, parentId: link.parentId },
			);
			this.snapshot = await this.read(selection);
		} catch (error) {
			this.error = describeError(error);
		} finally {
			this.busy = false;
			this.render();
		}
	}

	private renderFooter(root: HTMLElement, summary: SummaryModel): void {
		if (summary.manifestName === "") return;
		const footer = root.createDiv({ cls: "fit-inspector-footer" });
		setIcon(footer.createSpan({ cls: "fit-inspector-footer-icon" }), "check");
		footer.createSpan({ text: `Saved to ${summary.manifestName}`, cls: "fit-inspector-small fit-inspector-muted" });
	}

	private renderError(root: HTMLElement, error: ErrorModel): void {
		const box = root.createDiv({ cls: `fit-inspector-error is-${error.code}`, attr: { role: "alert" } });
		setIcon(box.createSpan({ cls: "fit-inspector-error-icon" }), "circle-alert");
		const text = box.createDiv({ cls: "fit-inspector-error-text" });
		text.createDiv({ text: error.title, cls: "fit-inspector-strong" });
		text.createDiv({ text: error.message, cls: "fit-inspector-small" });
	}

	// ---- external actions ----

	private async openFile(path: string | null): Promise<void> {
		const folder = this.snapshot?.subject.folder;
		if (path === null || !folder) return;
		try {
			if (this.deps.openFile) await this.deps.openFile(folder, path);
			else await openInVault(this.app, folder, path);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error));
		}
	}

	private openUrl(url: string): void {
		if (this.deps.openUrl) void this.deps.openUrl(url);
		else void openInObsidianBrowser(this.app, url);
	}
}

async function openInVault(app: InspectorView["app"], subjectFolder: string, path: string): Promise<void> {
	const adapter = app.vault.adapter;
	const base = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : "";
	const rel = base ? vaultRelativePath(base, subjectFolder, path) : null;
	const file = rel ? app.vault.getAbstractFileByPath(normalizePath(rel)) : null;
	if (!(file instanceof TFile)) throw new Error(`Cannot open ${path}: it is not in this vault.`);
	await app.workspace.getLeaf(false).openFile(file);
}

/** Register the inspector view and its command; returns the handle the graph uses to drive selection. */
export function register(plugin: Plugin, deps: InspectorDeps): InspectorHandle {
	plugin.registerView(VIEW_TYPE_INSPECTOR, (leaf) => new InspectorView(leaf, deps));

	const reveal = async (): Promise<InspectorView | null> => {
		const { workspace } = plugin.app;
		let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_INSPECTOR)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			if (!leaf) return null;
			await leaf.setViewState({ type: VIEW_TYPE_INSPECTOR, active: true });
		}
		await workspace.revealLeaf(leaf);
		return leaf.view instanceof InspectorView ? leaf.view : null;
	};

	plugin.addCommand({
		id: "open-item-inspector",
		name: "Open side panel",
		callback: () => {
			void reveal();
		},
	});

	return {
		reveal,
		select: async (selection) => {
			const view = await reveal();
			await view?.setSelection(selection);
		},
	};
}
