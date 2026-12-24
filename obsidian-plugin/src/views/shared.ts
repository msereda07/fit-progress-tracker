// Shared materials (FIT Nextcloud) in the plugin: the row under each subject, the folder chooser and running syncs.
// The share link is read from Obsidian's secret storage for each command and is never kept, shown or logged.

import { Menu, Modal, Notice, Setting, setIcon, ToggleComponent } from "obsidian";
import type { App } from "obsidian";
import { shareToken } from "../../../packages/core/src/shared/nextcloud";
import { sharedAddress, sharedCode } from "../../../packages/core/src/storage/shared";
import type { Backend } from "../backend";
import type { NextcloudCheckResult, NextcloudSubjectResult, NextcloudSyncResult, Subject } from "../contract";
import {
	describeSharedError,
	formatBytes,
	hasSharedList,
	progressText,
	reasonText,
	sharedKey,
	sharedRow,
	syncSummary,
	type SharedChoice,
	type SharedError,
	type SharedSettings,
	type SharePayload,
	type SyncSummary,
} from "../shared-model";

export interface SharedDeps {
	backend(): Backend;
	settings(): SharedSettings;
	saveSettings(): Promise<void>;
	openSettings(): void;
	openGraph(semester: string, subject: string): void;
	/** A row or notice has something new to show. */
	changed(): void;
	/** Files of the shared list `subject` changed on disk. */
	synced(semester: string, subject: string): Promise<void>;
}

interface Checked {
	key: string;
	/** Settles when the check ends, also when it fails. */
	done: Promise<void>;
	result: NextcloudCheckResult | null;
	error: SharedError | null;
}

interface Run {
	text: string;
	/** Where the progress is shown, once a row is drawn. */
	label: HTMLElement | null;
	cancel(): void;
}

const NEW_CHOICE: SharedChoice = { enabled: false, chosen: false, skip: [], recordings: false };

export class SharedMaterials {
	private checked: Checked | null = null;
	private readonly runs = new Map<string, Run>();
	private readonly errors = new Map<string, SharedError>();

	constructor(
		private readonly app: App,
		private readonly deps: SharedDeps,
	) {}

	/** Stops running syncs; what they finished stays on disk. */
	dispose(): void {
		for (const run of this.runs.values()) run.cancel();
	}

	/** The saved link, or null when none is set. */
	private link(): string | null {
		const { secret } = this.deps.settings();
		return (secret === "" ? null : this.app.secretStorage.getSecret(secret)) || null;
	}

	/** Looks at the share once per semester and link; `force` looks again. */
	check(semester: string, force = false): Promise<void> {
		const share = this.link();
		if (!this.deps.settings().enabled || share === null || semester === "") {
			this.checked = null;
			return Promise.resolve();
		}
		const key = `${semester}\n${share}`;
		const last = this.checked?.key === key ? this.checked : null;
		if (last !== null && !force) return last.done;
		const next: Checked = { key, done: Promise.resolve(), result: last?.result ?? null, error: null };
		next.done = this.deps
			.backend()
			.nextcloudCheck({ v: 1, share }, semester)
			.then(
				(result) => {
					next.result = result;
				},
				(error: unknown) => {
					next.result = null;
					next.error = describeSharedError(error, false);
				},
			)
			.then(() => {
				if (this.checked === next) this.deps.changed();
			});
		this.checked = next;
		return next.done;
	}

	/** The start-up check: only for a semester with a subject that is turned on. */
	async checkAtStart(semester: string): Promise<void> {
		const { subjects } = this.deps.settings();
		if (Object.entries(subjects).some(([key, choice]) => choice.enabled && key.startsWith(`${semester}/`))) await this.check(semester);
	}

	/** One line for the settings: whether the link works. */
	async status(semester: string): Promise<string> {
		const link = this.link();
		if (link === null) return "Public link to the shared folder: https://nextcloud.fit.vutbr.cz/s/...";
		if (shareToken(link) === null) return "This is not a link of the form https://nextcloud.fit.vutbr.cz/s/...";
		if (semester === "") return "Link saved. It is checked when the workspace has a semester.";
		await this.check(semester, true);
		if (this.checked?.error) return this.checked.error.message;
		return this.checked?.result ? `Connected, ${this.checked.result.folders} folders.` : "";
	}

	// ---- subjects panel ----

	/** What concerns all rows: no link yet, or a failed check. */
	renderNotice(el: HTMLElement, semester: string): void {
		if (!this.deps.settings().enabled) return;
		if (this.link() === null) {
			this.renderError(el, { message: "Shared materials: no share link is set.", action: "settings" }, () => {});
			return;
		}
		void this.check(semester);
		if (this.checked?.error) this.renderError(el, this.checked.error, () => void this.check(semester, true));
		else if (this.checked?.result === null) el.createDiv({ text: "Checking shared materials...", cls: "fit-tracker-muted" });
	}

	renderRow(el: HTMLElement, semester: string, subject: Subject): void {
		const settings = this.deps.settings();
		if (!settings.enabled) return;
		const { code } = subject;
		const key = sharedKey(semester, code);
		const enabled = settings.subjects[key]?.enabled === true;
		const listed = hasSharedList(subject);
		const row = sharedRow(this.checked?.result?.subjects.find((s) => s.code === code) ?? null, enabled, listed);
		if (row === null) return;
		const run = this.runs.get(key);

		const line = el.createDiv({ cls: "fit-tracker-shared" });
		if (row.toggle) {
			new ToggleComponent(line)
				.setValue(enabled)
				.setTooltip(`Shared materials for ${code}`)
				.onChange((on) => void this.turn(semester, code, on));
		}
		if (listed) {
			const open = line.createEl("button", {
				text: "Shared materials",
				cls: "fit-tracker-shared-open",
				attr: { type: "button", "aria-label": `Open ${code} shared materials graph` },
			});
			open.addEventListener("click", () => this.deps.openGraph(semester, sharedAddress(code)));
			const percent = line.createSpan({ cls: "fit-tracker-percent" });
			void this.deps.backend().listSections(semester, sharedAddress(code)).then(
				({ progress }) => percent.setText(progress.percent === null ? "not rated" : `${progress.percent}%`),
				() => {},
			);
		} else {
			line.createSpan({ text: "Shared materials", cls: "fit-tracker-muted" });
		}
		const status = line.createSpan({ text: run?.text ?? row.status, cls: "fit-tracker-meta fit-tracker-shared-status", attr: { role: "status" } });
		if (run) {
			run.label = status;
			line.createEl("button", { text: "Cancel", attr: { type: "button" } }).addEventListener("click", () => run.cancel());
		} else if (row.sync) {
			line.createEl("button", { text: "Sync", attr: { type: "button", "aria-label": `Sync ${code} shared materials` } })
				.addEventListener("click", () => void this.sync(semester, code));
			const more = line.createEl("button", { cls: "clickable-icon", attr: { type: "button", "aria-label": `More for ${code} shared materials` } });
			setIcon(more, "more-horizontal");
			more.addEventListener("click", (event) => {
				new Menu()
					.addItem((item) => item.setTitle("Choose folders").setIcon("list-checks").onClick(() => this.choose(semester, code)))
					.addItem((item) => item.setTitle("Full check").setIcon("refresh-cw").onClick(() => void this.sync(semester, code, true)))
					.showAtMouseEvent(event);
			});
		}
		const error = this.errors.get(key);
		if (error && !run) this.renderError(el, error, () => void this.sync(semester, code));
	}

	private renderError(el: HTMLElement, error: SharedError, retry: () => void): void {
		const box = el.createDiv({ cls: "fit-tracker-error fit-tracker-shared-error", attr: { role: "alert" } });
		box.createSpan({ text: error.message });
		if (error.action === null) return;
		const settings = error.action === "settings";
		box.createEl("button", { text: settings ? "Settings" : "Retry", attr: { type: "button" } }).addEventListener("click", () => {
			if (settings) this.deps.openSettings();
			else retry();
		});
	}

	// ---- choices ----

	private async save(key: string, change: Partial<SharedChoice>): Promise<void> {
		const { subjects } = this.deps.settings();
		subjects[key] = { ...NEW_CHOICE, ...subjects[key], ...change };
		await this.deps.saveSettings();
	}

	private async turn(semester: string, code: string, on: boolean): Promise<void> {
		const key = sharedKey(semester, code);
		if (on && this.deps.settings().subjects[key]?.chosen !== true) {
			this.choose(semester, code);
			return;
		}
		if (!on) this.runs.get(key)?.cancel();
		this.errors.delete(key);
		await this.save(key, { enabled: on });
		this.deps.changed();
	}

	/** Asks which folders to download, then syncs. Closing the dialog changes nothing (a new toggle goes back to off). */
	private choose(semester: string, code: string): void {
		const share = this.link();
		if (share === null) {
			new Notice("Set the share link in the FIT Tracker settings first.");
			this.deps.changed();
			return;
		}
		const key = sharedKey(semester, code);
		new ChooserModal(this.app, {
			code,
			choice: this.deps.settings().subjects[key] ?? NEW_CHOICE,
			load: () => this.deps.backend().nextcloudSubject({ v: 1, share }, semester, code),
			onChoose: async (skip, recordings) => {
				await this.save(key, { enabled: true, chosen: true, skip, recordings });
				await this.sync(semester, code);
			},
			onCancel: () => this.deps.changed(),
		}).open();
	}

	// ---- downloads ----

	private async sync(semester: string, code: string, full = false): Promise<void> {
		const key = sharedKey(semester, code);
		const { skip, recordings } = this.deps.settings().subjects[key] ?? NEW_CHOICE;
		try {
			const summary = syncSummary(code, await this.run(semester, code, { skip, recordings, full }));
			if (summary.details.length > 0) new SummaryModal(this.app, summary).open();
			else new Notice(summary.text);
		} catch (error) {
			const described = describeSharedError(error, true);
			if ((error as { code?: unknown }).code === "cancelled") new Notice(`${code} shared materials: ${described.message}`);
			else this.errors.set(key, described);
			this.deps.changed();
		}
		await this.check(semester, true);
	}

	/** Downloads deleted files of the shared list `subject` again. Throws a message for the user when some are missing. */
	async download(semester: string, subject: string, paths: string[]): Promise<void> {
		const code = sharedCode(subject);
		if (code === null) return;
		let result: NextcloudSyncResult;
		try {
			result = await this.run(semester, code, { only: paths });
		} catch (error) {
			throw new Error(describeSharedError(error, true).message);
		}
		if (result.failed.length > 0) throw new Error(result.failed.map(({ path, reason }) => `${path}: ${reasonText(reason)}`).join("\n"));
	}

	private async run(semester: string, code: string, request: Omit<SharePayload, "v" | "share">): Promise<NextcloudSyncResult> {
		const key = sharedKey(semester, code);
		if (this.runs.has(key)) throw new Error(`${code} shared materials are already being downloaded. Try again when that finishes.`);
		const share = this.link();
		if (share === null) throw new Error("nextcloud: link-invalid");
		const run: Run = { text: "Starting", label: null, cancel: () => {} };
		this.runs.set(key, run);
		this.errors.delete(key);
		try {
			const started = this.deps.backend().nextcloudSync({ v: 1, share, ...request }, semester, code, (event) => {
				run.text = progressText(event) ?? run.text;
				run.label?.setText(run.text);
			});
			run.cancel = () => started.cancel();
			this.deps.changed();
			return (await started.done).result;
		} finally {
			this.runs.delete(key);
			// Also after a failure or a cancel: files that finished are already in the list.
			await this.deps.synced(semester, sharedAddress(code)).catch((error: unknown) => {
				console.error("fit-tracker: view refresh failed", error);
			});
		}
	}

	/** Whether to delete the item: asks first when a shared file could not be downloaded again as it is. */
	async confirmDelete(semester: string, subject: string, itemId: string): Promise<boolean> {
		if (sharedCode(subject) === null || (await this.deps.backend().canDownloadAgain(semester, subject, itemId))) return true;
		return new Promise((resolve) => new ConfirmDeleteModal(this.app, resolve).open());
	}
}

interface ChooserOptions {
	code: string;
	choice: SharedChoice;
	load(): Promise<NextcloudSubjectResult>;
	onChoose(skip: string[], recordings: boolean): Promise<void>;
	onCancel(): void;
}

class ChooserModal extends Modal {
	private chosen = false;

	constructor(
		app: App,
		private readonly options: ChooserOptions,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(`Shared materials for ${this.options.code}`);
		void this.load();
	}

	private async load(): Promise<void> {
		this.contentEl.empty();
		this.contentEl.createDiv({ text: "Reading the shared folder...", cls: "fit-tracker-muted" });
		try {
			const found = await this.options.load();
			this.contentEl.empty();
			this.render(found);
		} catch (error) {
			this.contentEl.empty();
			this.contentEl.createDiv({ text: describeSharedError(error, false).message, cls: "fit-tracker-error" });
			new Setting(this.contentEl).addButton((button) => button.setButtonText("Retry").onClick(() => void this.load()));
		}
	}

	private render(found: NextcloudSubjectResult): void {
		const skip = new Set(this.options.choice.skip);
		let recordings = found.recordings !== null && this.options.choice.recordings;
		const total = (): number =>
			found.folders.reduce((sum, { name, size }) => sum + (skip.has(name) ? 0 : size), found.loose + (recordings ? (found.recordings ?? 0) : 0));
		const list = this.contentEl.createDiv({ cls: "fit-tracker-shared-folders" });
		for (const { name, size } of found.folders) {
			new Setting(list).setName(name).setDesc(formatBytes(size)).addToggle((toggle) =>
				toggle.setValue(!skip.has(name)).onChange((on) => {
					if (on) skip.delete(name);
					else skip.add(name);
					update();
				}),
			);
		}
		if (found.recordings !== null) {
			new Setting(list).setName("Recordings").setDesc(formatBytes(found.recordings)).addToggle((toggle) =>
				toggle.setValue(recordings).onChange((on) => {
					recordings = on;
					update();
				}),
			);
		}
		const text = this.contentEl.createEl("p", { attr: { role: "status" } });
		const update = (): void => {
			text.setText(
				`Selected: up to ${formatBytes(total())}. Free disk space: ${formatBytes(found.free)}. ` +
					"Files go into your vault, so vault sync and backups will include them.",
			);
		};
		update();
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((button) =>
				button.setButtonText("Download").setCta().onClick(() => {
					this.chosen = true;
					this.close();
					void this.options.onChoose([...skip], recordings);
				}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.chosen) this.options.onCancel();
	}
}

class SummaryModal extends Modal {
	constructor(
		app: App,
		private readonly summary: SyncSummary,
	) {
		super(app);
	}

	onOpen(): void {
		this.modalEl.addClass("fit-start-modal");
		this.titleEl.setText(this.summary.text);
		for (const { heading, rows } of this.summary.details) {
			this.contentEl.createEl("p", { text: heading });
			const list = this.contentEl.createDiv({ cls: "fit-start-rows" });
			for (const { name, note } of rows) {
				const row = list.createDiv({ cls: "fit-start-file is-muted" });
				row.createSpan({ text: name, cls: "fit-start-file-name", attr: { title: name } });
				row.createSpan({ text: note, cls: "fit-start-small fit-start-file-outcome" });
			}
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class ConfirmDeleteModal extends Modal {
	private confirmed = false;

	constructor(
		app: App,
		private readonly answer: (confirmed: boolean) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText("Delete this file?");
		this.contentEl.createEl("p", {
			text: "You changed this file, or it did not come from the server. It cannot be downloaded again the way it is now.",
		});
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((button) =>
				button.setButtonText("Delete").setWarning().onClick(() => {
					this.confirmed = true;
					this.close();
				}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
		this.answer(this.confirmed);
	}
}
