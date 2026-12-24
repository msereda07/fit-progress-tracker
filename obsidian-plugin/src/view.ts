import { ItemView, WorkspaceLeaf } from "obsidian";
import { BackendError } from "./backend";
import { toNumber } from "./num";
import type { Subject } from "./contract";
import type FitTrackerPlugin from "./main";
import { openGraph } from "./views/graph";

export const VIEW_TYPE_SUBJECTS = "fit-tracker-subjects";

/** Read-only list of the selected semester's subjects with rated progress. */
export class SubjectsView extends ItemView {
	private readonly plugin: FitTrackerPlugin;
	private loading = 0;
	/** Where the shared-materials parts are drawn; they change on their own, without a reload of the list. */
	private shared: { semester: string; notice: HTMLElement; rows: { el: HTMLElement; code: string }[] } | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: FitTrackerPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_SUBJECTS;
	}

	getDisplayText(): string {
		return "FIT subjects";
	}

	getIcon(): string {
		return "graduation-cap";
	}

	async onOpen(): Promise<void> {
		await this.refresh();
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}

	async refresh(): Promise<void> {
		const token = ++this.loading;
		const root = this.contentEl;
		root.empty();
		root.addClass("fit-tracker-view");

		const header = root.createDiv({ cls: "fit-tracker-header" });
		const heading = header.createEl("h4", { text: "FIT subjects", cls: "fit-tracker-title" });
		const refreshButton = header.createEl("button", { text: "Refresh", cls: "fit-tracker-refresh" });
		refreshButton.addEventListener("click", () => {
			void this.refresh();
			// Only this button asks the server again; other refreshes use the last answer.
			if (this.shared) void this.plugin.shared.check(this.shared.semester, true);
		});
		const body = root.createDiv({ cls: "fit-tracker-body" });
		body.createDiv({ text: "Loading...", cls: "fit-tracker-muted" });

		try {
			const backend = this.plugin.backend();
			if (!backend.root) throw new Error("No workspace root: set one in the FIT Tracker settings.");
			let semester = this.plugin.settings.semester;
			if (!semester) {
				const semesters = await backend.listSemesters();
				semester = semesters[semesters.length - 1] ?? "";
			}
			if (token !== this.loading) return;
			body.empty();
			if (!semester) {
				body.createDiv({ text: "No semesters found in the workspace.", cls: "fit-tracker-muted" });
				return;
			}
			heading.setText(`FIT subjects - ${semester}`);
			const subjects = await backend.listSubjects(semester);
			if (token !== this.loading) return;
			const others = backend.separateCodes().filter((code) => !subjects.some((s) => s.code === code));
			this.renderSubjects(body, subjects, others, semester);
		} catch (error) {
			if (token !== this.loading) return;
			body.empty();
			this.renderError(body, error);
		}
	}

	/** Redraw only the shared-materials parts. */
	paintShared(): void {
		if (!this.shared) return;
		const { semester, notice, rows } = this.shared;
		notice.empty();
		this.plugin.shared.renderNotice(notice, semester);
		for (const { el, code } of rows) {
			el.empty();
			this.plugin.shared.renderRow(el, semester, code);
		}
	}

	/** `others`: codes of subjects that are not in the semester and have shared materials. */
	private renderSubjects(container: HTMLElement, subjects: Subject[], others: string[], semester: string): void {
		if (subjects.length === 0) container.createDiv({ text: "No subjects in this semester.", cls: "fit-tracker-muted" });
		const notice = container.createDiv();
		const rows: { el: HTMLElement; code: string }[] = [];
		const list = container.createEl("ul", { cls: "fit-tracker-subjects" });
		for (const subject of subjects) {
			const { progress } = subject;
			const row = list.createEl("li", { cls: "fit-tracker-subject" });
			const top = row.createEl("button", {
				cls: "fit-tracker-subject-top fit-tracker-subject-link",
				attr: { type: "button", "aria-label": `Open ${subject.code} study graph` },
			});
			top.addEventListener("click", () => openGraph(this.plugin, { semester, subject: subject.code }));
			top.createSpan({ text: subject.code, cls: "fit-tracker-code" });
			top.createSpan({ text: subject.title, cls: "fit-tracker-subject-title" });
			top.createSpan({
				text: progress.percent === null ? "not rated" : `${progress.percent}%`,
				cls: "fit-tracker-percent",
			});

			const bar = row.createDiv({ cls: "fit-tracker-bar" });
			const fill = bar.createDiv({ cls: "fit-tracker-bar-fill" });
			fill.style.width = `${Math.max(0, Math.min(100, toNumber(progress.percent ?? 0)))}%`;
			bar.setAttr("aria-label", progress.bar);

			const meta = row.createDiv({ cls: "fit-tracker-meta" });
			meta.setText(
				`${progress.completed_weight}/${progress.total_weight} weight - ${progress.rated_items} rated, ` +
					`${progress.unrated_items} unrated`,
			);
			if (progress.unrated_items > 0) meta.addClass("fit-tracker-has-unrated");
			rows.push({ el: row.createDiv(), code: subject.code });
		}
		for (const code of this.plugin.shared.connected() ? others : []) {
			const row = list.createEl("li", { cls: "fit-tracker-subject" });
			row.createSpan({ text: code, cls: "fit-tracker-code" });
			rows.push({ el: row.createDiv(), code });
		}
		this.shared = { semester, notice, rows };
		this.paintShared();
	}

	private renderError(container: HTMLElement, error: unknown): void {
		const box = container.createDiv({ cls: "fit-tracker-error" });
		if (error instanceof BackendError) {
			box.createDiv({ text: `${error.command}: ${error.code}`, cls: "fit-tracker-error-code" });
			box.createDiv({ text: error.message });
		} else {
			box.createDiv({ text: error instanceof Error ? error.message : String(error) });
		}
	}
}
