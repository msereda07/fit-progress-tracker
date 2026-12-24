// Shared materials (FIT Nextcloud) in the plugin: the row under each subject, the folder chooser and running syncs.
// The share link is read from Obsidian's secret storage for each command and is never kept, shown or logged.

import { existsSync } from "fs";
import { join } from "path";
import { FuzzySuggestModal, Menu, Modal, Notice, Setting, setIcon, ToggleComponent } from "obsidian";
import type { App, FuzzyMatch } from "obsidian";
import { matchFolders, NEXTCLOUD_ORIGIN, shareToken } from "../../../packages/core/src/shared/nextcloud";
import { separateDir, SHARED_DIR, sharedAddress, sharedCode } from "../../../packages/core/src/storage/shared";
import type { Backend, EventRun } from "../backend";
import type { ImportEvent, ListItemsResult, NextcloudCheckResult, NextcloudSubjectResult, NextcloudSyncResult } from "../contract";
import {
	describeSharedError,
	formatBytes,
	joinResults,
	progressText,
	reasonText,
	remoteLinks,
	remotePath,
	sharedKey,
	sharedRow,
	shareSubjects,
	syncSummary,
	withRemote,
	type RemoteFile,
	type SharedChoice,
	type SharedError,
	type SharedSettings,
	type ShareFolder,
	type SharePayload,
	type SyncSummary,
} from "../shared-model";

export interface SharedDeps {
	backend(): Backend;
	settings(): SharedSettings;
	saveSettings(): Promise<void>;
	openSettings(): void;
	/** Leaves the settings and shows the FIT subjects panel, where downloads show their progress. */
	showSubjects(): void;
	openGraph(semester: string, subject: string): void;
	/** A row or notice has something new to show. */
	changed(): void;
	/** Files of the shared list `subject` changed on disk. */
	synced(semester: string, subject: string): Promise<void>;
	/** Moves a folder, with the links of the vault that point into it. */
	move(from: string, to: string): Promise<void>;
}

interface Checked {
	share: string;
	/** Settles when the check ends, also when it fails. */
	done: Promise<void>;
	result: NextcloudCheckResult | null;
	error: SharedError | null;
}

/** What the share has for one subject. */
interface Listing {
	share: string;
	/** Null until it is read. */
	files: readonly RemoteFile[] | null;
	done: Promise<void>;
}

interface Run {
	text: string;
	/** Where the progress is shown, once a row is drawn. */
	label: HTMLElement | null;
	cancel(): void;
}

/** Name of the secret that holds the share link. */
const SHARE_SECRET = "fit-tracker-share-link";

const NEW_CHOICE: SharedChoice = { enabled: false, chosen: false, skip: [], recordings: false };

export class SharedMaterials {
	/** The last check of each semester. */
	private readonly checks = new Map<string, Checked>();
	private readonly runs = new Map<string, Run>();
	private readonly errors = new Map<string, SharedError>();
	/** By subject code: the share knows no semesters. */
	private readonly listings = new Map<string, Listing>();
	/** Subjects whose download starts after the running one. */
	private readonly waiting = new Set<string>();

	constructor(
		private readonly app: App,
		private readonly deps: SharedDeps,
	) {}

	/** Stops running syncs; what they finished stays on disk. */
	dispose(): void {
		this.waiting.clear();
		for (const run of this.runs.values()) run.cancel();
	}

	/** The saved link, or null when none is set. */
	private link(): string | null {
		const { secret } = this.deps.settings();
		return (secret === "" ? null : this.app.secretStorage.getSecret(secret)) || null;
	}

	/** What is known about the semester with the saved link. */
	private checked(semester: string): Checked | null {
		const known = this.checks.get(semester);
		return this.deps.settings().enabled && known !== undefined && known.share === this.link() ? known : null;
	}

	/** Looks at the share once per semester and link; `force` looks again. */
	check(semester: string, force = false): Promise<void> {
		const share = this.link();
		if (!this.deps.settings().enabled || share === null) return Promise.resolve();
		const last = this.checked(semester);
		if (last !== null && !force) return last.done;
		const next: Checked = { share, done: Promise.resolve(), result: last?.result ?? null, error: null };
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
				if (this.checks.get(semester) === next) this.deps.changed();
			});
		this.checks.set(semester, next);
		return next.done;
	}

	/** The start-up check: only for a semester with a subject that is turned on. */
	async checkAtStart(semester: string): Promise<void> {
		const { subjects } = this.deps.settings();
		if (Object.entries(subjects).some(([key, choice]) => choice.enabled && key.startsWith(`${semester}/`))) await this.check(semester);
	}

	// ---- the link ----

	connected(): boolean {
		return this.deps.settings().enabled && this.link() !== null;
	}

	/**
	 * Checks a new link once and asks which subjects to download. Resolves to true when the link is saved, which turns
	 * shared materials on; the downloads then run one after another.
	 */
	async connect(link: string, semester: string): Promise<boolean> {
		const share = `${NEXTCLOUD_ORIGIN}/s/${shareToken(link) ?? ""}`;
		const codes = await new Promise<string[] | null>((resolve) => {
			new ConnectModal(this.app, {
				load: () => this.deps.backend().nextcloudCheck({ v: 1, share }, semester),
				isOn: (code) => this.deps.settings().subjects[sharedKey(semester, code)]?.enabled ?? true,
				onConnect: async (result, choices) => {
					this.app.secretStorage.setSecret(SHARE_SECRET, share);
					const settings = this.deps.settings();
					Object.assign(settings, { enabled: true, secret: SHARE_SECRET });
					for (const [code, enabled] of choices) {
						const key = sharedKey(semester, code);
						if (enabled || settings.subjects[key]) await this.save(key, enabled ? { enabled, chosen: true } : { enabled });
					}
					await this.deps.saveSettings();
					this.checks.set(semester, { share, done: Promise.resolve(), result, error: null });
				},
				onClose: resolve,
			}).open();
		});
		if (codes === null) return false;
		this.deps.showSubjects();
		void this.syncAll(semester, codes);
		return true;
	}

	private async syncAll(semester: string, codes: readonly string[]): Promise<void> {
		for (const code of codes) this.waiting.add(sharedKey(semester, code));
		this.deps.changed();
		for (const code of codes) if (this.waiting.has(sharedKey(semester, code))) await this.sync(semester, code);
	}

	/** Forgets the link and hides the switches. Files and the choices per subject stay. */
	async disconnect(): Promise<void> {
		this.dispose();
		const settings = this.deps.settings();
		if (settings.secret === SHARE_SECRET) this.app.secretStorage.setSecret(SHARE_SECRET, "");
		Object.assign(settings, { enabled: false, secret: "" });
		await this.deps.saveSettings();
		this.deps.changed();
	}

	/** One line for the settings about the saved link. Asks the server only when it did not answer yet. */
	async status(semester: string): Promise<string> {
		await this.check(semester, (this.checked(semester)?.error ?? null) !== null);
		const checked = this.checked(semester);
		if (checked?.error) return checked.error.message;
		return checked?.result ? `Connected, ${checked.result.folders.length} folders.` : "";
	}

	// ---- where the files are ----

	hasList(semester: string, code: string): boolean {
		return this.listFolder(semester, code) !== null;
	}

	/** The folder of a subject's shared list, or null when nothing was downloaded yet. */
	private listFolder(semester: string, code: string): string | null {
		const folder = this.deps.backend().folderOf(semester, sharedAddress(code));
		return folder !== null && existsSync(join(folder, `${code}.toml`)) ? folder : null;
	}

	/**
	 * Keeps shared materials in one folder for all subjects, or in the folder of each subject, and moves those that are
	 * here. Resolves to the folders that stayed because something is in the way.
	 */
	async setSeparate(separate: boolean): Promise<string[]> {
		if (this.runs.size > 0 || this.waiting.size > 0) throw new Error("Shared materials are being downloaded. Try again when that finishes.");
		this.deps.settings().separate = separate;
		await this.deps.saveSettings();
		const backend = this.deps.backend();
		const stayed: string[] = [];
		// The newest first: one folder can serve a subject of two years, and goes back to the later one.
		for (const semester of (await backend.listSemesters()).reverse()) {
			for (const { code } of await backend.listSubjects(semester)) {
				const from = this.listFolder(semester, code);
				const to = separate ? separateDir(backend.root, code) : join(backend.folderOf(semester, code)!, SHARED_DIR);
				if (from === null || from === to) continue;
				if (existsSync(to)) stayed.push(from);
				else await this.deps.move(from, to);
			}
		}
		return stayed;
	}

	// ---- files on the server ----

	/** Reads which files the share has for a subject, once per link. Throws a message for the user. */
	async load(code: string, again = false): Promise<void> {
		const share = this.link();
		if (!this.deps.settings().enabled || share === null) throw new Error("Add the Nextcloud link in the FIT Tracker settings first.");
		const known = this.listings.get(code);
		if (!again && known?.share === share) return known.done;
		const next: Listing = { share, files: known?.share === share ? known.files : null, done: Promise.resolve() };
		next.done = this.deps
			.backend()
			.nextcloudList({ v: 1, share }, code)
			.then(
				({ files }) => {
					next.files = files;
				},
				(error: unknown) => {
					if (this.listings.get(code) === next) this.listings.delete(code);
					throw new Error(describeSharedError(error, false).message);
				},
			);
		this.listings.set(code, next);
		return next.done;
	}

	/** The shared list of a subject with the files that are only on the server, as far as they are known. `local` is null when nothing is downloaded. */
	withRemote(semester: string, code: string, local: ListItemsResult | null): ListItemsResult {
		const folder = this.deps.backend().folderOf(semester, sharedAddress(code)) ?? "";
		const files = this.connected() ? (this.listings.get(code)?.files ?? []) : [];
		return withRemote(local, code, folder, files.filter(({ path }) => !existsSync(join(folder, path))));
	}

	/** The list of any subject; for shared materials as `withRemote` gives it. */
	async listItems(semester: string, subject: string): Promise<ListItemsResult> {
		const backend = this.deps.backend();
		const code = sharedCode(subject);
		if (code === null || (this.listings.get(code)?.files ?? null) === null) return backend.listItems(semester, subject);
		return this.withRemote(semester, code, this.hasList(semester, code) ? await backend.listItems(semester, subject) : null);
	}

	/** Lets the user choose one of the share's subjects, whether it is in the workspace or not. */
	async pick(semester: string): Promise<string | null> {
		if (!this.connected()) {
			new Notice("Add the Nextcloud link in the settings first.");
			this.deps.openSettings();
			return null;
		}
		await this.check(semester, (this.checked(semester)?.error ?? null) !== null);
		const checked = this.checked(semester);
		if (!checked?.result) {
			new Notice(checked?.error?.message ?? "The Nextcloud server did not answer.");
			return null;
		}
		const titles = new Map((await this.deps.backend().listSubjects(semester)).map((s) => [s.code, s.title]));
		const options = shareSubjects(checked.result.folders).map((folder) => ({
			...folder,
			title: titles.get(folder.code) ?? "",
			here: this.hasList(semester, folder.code),
		}));
		return new Promise((resolve) => new SubjectPicker(this.app, options, resolve).open());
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
		const checked = this.checked(semester);
		if (checked?.error) this.renderError(el, checked.error, () => void this.check(semester, true));
		else if (checked?.result === null) el.createDiv({ text: "Checking shared materials...", cls: "fit-tracker-muted" });
	}

	renderRow(el: HTMLElement, semester: string, code: string): void {
		const settings = this.deps.settings();
		if (!settings.enabled) return;
		const key = sharedKey(semester, code);
		const enabled = settings.subjects[key]?.enabled === true;
		const listed = this.hasList(semester, code);
		const row = sharedRow(this.checked(semester)?.result?.subjects.find((s) => s.code === code) ?? null, enabled, listed);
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
		const status = line.createSpan({ text: run?.text ?? (this.waiting.has(key) ? "Waiting" : row.status), cls: "fit-tracker-meta fit-tracker-shared-status", attr: { role: "status" } });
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
		if (!on) {
			this.waiting.delete(key);
			this.runs.get(key)?.cancel();
		}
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
			this.report(code, await this.run(semester, code, { skip, recordings, full }));
		} catch (error) {
			const described = describeSharedError(error, true);
			if ((error as { code?: unknown }).code === "cancelled") new Notice(`${code} shared materials: ${described.message}`);
			else this.errors.set(key, described);
			this.deps.changed();
		}
		await this.check(semester, true);
	}

	private report(code: string, result: NextcloudSyncResult): void {
		const summary = syncSummary(code, result);
		if (summary.details.length > 0) new SummaryModal(this.app, summary).open();
		else new Notice(summary.text);
	}

	/** The folder of the share that holds the subject's files, or null when there is none (or no check of the semester yet). */
	folderOf(semester: string, code: string): { name: string; size: number } | null {
		const folders = this.checked(semester)?.result?.folders ?? [];
		const [name, second] = matchFolders(code, folders.map((f) => f.name));
		return second === undefined ? (folders.find((f) => f.name === name) ?? null) : null;
	}

	/**
	 * Turns shared materials on for a subject and downloads them, with the folders chosen before (at first all). With
	 * `all` nothing that `withRemote` shows is left out: not a folder, and not a type that is off in the settings.
	 */
	fetch(semester: string, code: string, onEvent: (event: ImportEvent) => void, all = false): EventRun<NextcloudSyncResult> {
		const key = sharedKey(semester, code);
		const start = async (): Promise<{ result: NextcloudSyncResult; warnings: [] }> => {
			await this.save(key, { enabled: true, chosen: true, ...(all ? { skip: [] } : {}) });
			const { skip, recordings } = this.deps.settings().subjects[key]!;
			try {
				let result = await this.run(semester, code, { skip, recordings }, onEvent);
				const left = all ? remoteLinks(await this.listItems(semester, sharedAddress(code))).map(({ url }) => remotePath(url)!) : [];
				if (left.length > 0) result = joinResults(result, await this.run(semester, code, { only: left }, onEvent), left);
				this.report(code, result);
				return { result, warnings: [] };
			} catch (error) {
				if ((error as { code?: unknown }).code === "cancelled") throw error;
				throw new Error(describeSharedError(error, true).message);
			} finally {
				void this.check(semester, true);
			}
		};
		return { done: start(), cancel: () => this.runs.get(key)?.cancel() };
	}

	/** Downloads these files of the shared list `subject`, also deleted ones. Throws a message for the user when some are missing. */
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

	private async run(
		semester: string,
		code: string,
		request: Omit<SharePayload, "v" | "share">,
		onEvent?: (event: ImportEvent) => void,
	): Promise<NextcloudSyncResult> {
		const key = sharedKey(semester, code);
		if (request.only === undefined) this.waiting.delete(key);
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
				onEvent?.(event);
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

interface PickerOption extends ShareFolder {
	/** Of the subject in the workspace, else "". */
	title: string;
	/** Something of it is downloaded. */
	here: boolean;
}

class SubjectPicker extends FuzzySuggestModal<PickerOption> {
	constructor(
		app: App,
		private readonly options: PickerOption[],
		private readonly choose: (code: string | null) => void,
	) {
		super(app);
		this.setPlaceholder("Search the subjects on Nextcloud");
	}

	getItems(): PickerOption[] {
		return this.options;
	}

	getItemText({ code, title }: PickerOption): string {
		return title === "" || title === code ? code : `${code} ${title}`;
	}

	renderSuggestion(match: FuzzyMatch<PickerOption>, el: HTMLElement): void {
		el.addClass("fit-tracker-shared-option");
		super.renderSuggestion(match, el.createSpan());
		el.createSpan({ text: `${match.item.here ? "downloaded, " : ""}${formatBytes(match.item.size)}`, cls: "fit-tracker-muted" });
	}

	onChooseItem({ code }: PickerOption): void {
		this.choose(code);
	}

	onClose(): void {
		super.onClose();
		// Obsidian closes the dialog before it reports the choice.
		window.setTimeout(() => this.choose(null));
	}
}

interface ConnectOptions {
	load(): Promise<NextcloudCheckResult>;
	/** Whether the subject is selected at first. */
	isOn(code: string): boolean;
	/** `choices`: each subject with a folder, and whether to download it. */
	onConnect(result: NextcloudCheckResult, choices: ReadonlyMap<string, boolean>): Promise<void>;
	/** `codes`: the subjects to download, or null when the user did not connect. */
	onClose(codes: string[] | null): void;
}

class ConnectModal extends Modal {
	private codes: string[] | null = null;

	constructor(
		app: App,
		private readonly options: ConnectOptions,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText("Connect shared materials");
		void this.load();
	}

	private async load(): Promise<void> {
		this.contentEl.empty();
		const status = this.contentEl.createEl("p", { text: "Checking the link...", attr: { role: "status" } });
		const list = this.contentEl.createDiv({ cls: "fit-tracker-shared-folders" });
		this.contentEl.createEl("p", {
			cls: "fit-tracker-muted",
			text:
				"Files go into your vault, so vault sync and backups will include them. FIT Tracker never changes the server, " +
				"but anyone who has this link can change and delete the shared files, so keep it private.",
		});
		const buttons = new Setting(this.contentEl).addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()));
		try {
			const found = await this.options.load();
			const subjects = found.subjects.flatMap(({ code, folders: [name, second] }) => {
				const size = second === undefined ? found.folders.find((f) => f.name === name)?.size : undefined;
				return size === undefined ? [] : [{ code, size }];
			});
			const choices = new Map(subjects.map(({ code }) => [code, this.options.isOn(code)]));
			buttons.addButton((button) => {
				const update = (): void => {
					const chosen = subjects.filter(({ code }) => choices.get(code));
					button.setButtonText(chosen.length > 0 ? "Download" : "Connect");
					status.setText(
						subjects.length === 0
							? `The link works. The share has ${found.folders.length} folders, but none for the subjects of this semester.`
							: `The link works. Choose the subjects to download now. Selected: up to ${formatBytes(chosen.reduce((sum, { size }) => sum + size, 0))}.`,
					);
				};
				for (const { code, size } of subjects) {
					new Setting(list).setName(code).setDesc(formatBytes(size)).addToggle((toggle) =>
						toggle.setValue(choices.get(code) === true).onChange((on) => {
							choices.set(code, on);
							update();
						}),
					);
				}
				update();
				button.setCta().onClick(() => this.connect(found, choices, status));
			});
		} catch (error) {
			const { message, action } = describeSharedError(error, false);
			this.showError(status, message);
			if (action === "retry") buttons.addButton((button) => button.setButtonText("Try again").onClick(() => void this.load()));
		}
	}

	private async connect(found: NextcloudCheckResult, choices: ReadonlyMap<string, boolean>, status: HTMLElement): Promise<void> {
		try {
			await this.options.onConnect(found, choices);
			this.codes = [...choices].flatMap(([code, on]) => (on ? [code] : []));
			this.close();
		} catch (error) {
			this.showError(status, `The link was not saved: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private showError(status: HTMLElement, message: string): void {
		status.setText(message);
		status.addClass("fit-tracker-error");
	}

	onClose(): void {
		this.contentEl.empty();
		this.options.onClose(this.codes);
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
		if (found.loose > 0) new Setting(list).setName("Files outside folders").setDesc(`${formatBytes(found.loose)}, always included`);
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
