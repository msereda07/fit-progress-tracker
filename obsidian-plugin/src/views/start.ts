// Home: the subjects of a semester with their progress, and what adds more of them (web/Moodle crawler,
// local folder adoption, import activity and result). Pure logic lives in start-model.ts.

import { DropdownComponent, FuzzySuggestModal, ItemView, Modal, Notice, TFolder, ToggleComponent, setIcon } from "obsidian";
import type { App, Plugin, WorkspaceLeaf } from "obsidian";
import {
	DEFAULT_ALLOWED_TYPES,
	DEFAULT_ALLOWED_URLS,
	DEFAULT_START_PAGE,
	FETCH_TYPES,
	TYPE_META,
	normalizeStartPage,
	normalizeUrlRule,
	type FetchType,
} from "../../../packages/core/src/shared/whitelist";
import { BackendError } from "../backend";
import type { Backend, EventRun } from "../backend";
import type { AdoptResult, ImportEvent, NoteLinks, StartPageCatalog, Subject } from "../contract";
import { toNumber } from "../num";
import { formatBytes } from "../shared-model";
import { tagInput } from "../tag-input";
import { filterLinks, importMoreLabel, linkCount, linksNeedSession } from "./start-model";
import type { MoodleConnection } from "../session";
import { GROUP_PALETTE_SIZE } from "./graph-groups";
import type { SharedMaterials } from "./shared";
import { openInObsidianBrowser } from "./browser";
import { MOODLE_ORIGIN, signInRequests, withSiteCookies } from "../session-model";
import type { ElectronCookie, SignInRequest } from "../session-model";
import {
	activitySubject,
	adoptRows,
	adoptSummary,
	catalogCode,
	catalogSubjectKey,
	checkCodeTitle,
	countLabel,
	crawlDestination,
	defaultCrawlCode,
	describeError,
	finishActivity,
	folderArg,
	importOutcome,
	isActive,
	isSemester,
	manifestCode,
	markCancelling,
	phaseText,
	pickSemester,
	planModel,
	progressFraction,
	reduceEvent,
	savedImportDestination,
	selectedCatalogTargets,
	semesterCheckState,
	semesterLabel,
	semesterOptions,
	semesterProgress,
	startActivity,
	toggleSemesterSelection,
	vaultFolderChoices,
	visibleRows,
	type Activity,
	type ErrorModel,
	type FailureRow,
	type ImportedSubject,
	type ImportOutcome,
	type OutcomeRow,
	type PlanModel,
} from "./start-model";

export const VIEW_TYPE = "fit-tracker-start";
export type { ImportedSubject } from "./start-model";

const ADD_SEMESTER = "__add-semester__";
const MAX_CRAWL_DEPTH = 5;
const PROBE_DEBOUNCE_MS = 550;

export interface CrawlSettingsState {
	depth: number;
	allowUrls: string[];
	allowTypes: FetchType[];
	cleanNames?: boolean;
}

export interface StartDeps {
	backend(): Backend;
	readonly moodle: MoodleConnection;
	rememberDevice(): boolean;
	/** Default start page URL from plugin settings (defaults to FIT Moodle). */
	startPage?(): string;
	/** Live crawl settings (depth + URL/type whitelists) edited in Fetch -> Additional settings. */
	crawlSettings?(): CrawlSettingsState;
	/** Persists changes made in Fetch -> Additional settings. */
	updateCrawlSettings?(patch: Partial<CrawlSettingsState>): void | Promise<void>;
	/** Open plugin settings tab. */
	openSettings?(): void;
	/** Files from the FIT Nextcloud share: a line per subject, and fetched together with the subjects. */
	shared?: Pick<SharedMaterials, "connected" | "check" | "renderNotice" | "renderRow" | "folderOf" | "fetch">;
	/** Folder holding the semester folders (`--root`). */
	workspaceRoot(): string;
	/** Vault base path on disk, used to turn a picked vault folder into `--folder`. */
	vaultBasePath(): string;
	/** Configured semester; empty means the latest one. */
	semester(): string;
	/** Called when the user picks or adds another semester. */
	setSemester?(semester: string): void | Promise<void>;
	/** Called after every successful adopt apply or import (integration runs project-notes here). */
	onImported(subject: ImportedSubject): void | Promise<void>;
	/** Shows all of these subjects on the study map. */
	openMap?(semester: string, codes: string[]): void;
	/** Shows a subject on the study map. */
	openCourse?(subject: Pick<ImportedSubject, "semester" | "code">): void;
	/** Open an external source link in Obsidian's browser. Default: Obsidian Web Viewer or window.open. */
	openUrl?(url: string): void | Promise<void>;
	/** Opens a sign-in tab for links a third-party login blocked; true once the user signed in. */
	signIn?(request: SignInRequest, context: string): Promise<boolean>;
	/** Cookies collected by sign-in tabs; sent with imports so signed-in sites keep working. */
	siteCookies?(): Promise<ElectronCookie[]>;
}

export interface StartHandle {
	reveal(): Promise<StartView | null>;
}

interface PlanState {
	vaultRelative: string;
	semester: string;
	result: AdoptResult;
	model: PlanModel;
	code: string;
	title: string;
	errors: { code?: string; title?: string };
}

interface ResultState {
	outcome: ImportOutcome;
	subject: ImportedSubject;
}

/** "More" disclosure of the result card: unresolved links of the imported subject. */
interface MoreState {
	manifest: string;
	open: boolean;
	loading: boolean;
	notes: NoteLinks[] | null;
	error: string | null;
	filter: string;
	selected: Set<string>;
}

export class StartView extends ItemView {
	private readonly deps: StartDeps;
	private semesters: string[] = [];
	private semester = "";
	private addingSemester = false;
	/** null while they are read. */
	private subjects: Subject[] | null = null;
	/** Why the subjects could not be read. */
	private listError: ErrorModel | null = null;
	private subjectsEl: HTMLElement | null = null;
	/** Where the shared-materials parts are drawn; they change on their own, without a reload of the list. */
	private sharedEls: { notice: HTMLElement; rows: { el: HTMLElement; code: string }[] } | null = null;
	/** Whether the user opened or closed "Add material"; before that it is open only while there are no subjects. */
	private addOpen: boolean | null = null;
	private addEl: HTMLElement | null = null;
	private activity: Activity | null = null;
	private run: EventRun<unknown> | null = null;
	/** File events of the current run that a third-party sign-in blocked, and how many other files failed. */
	private blocked: ImportEvent[] = [];
	private otherFailures = 0;
	private plan: PlanState | null = null;
	private result: ResultState | null = null;
	private more: MoreState | null = null;
	private error: ErrorModel | null = null;
	private remember = true;
	private live: HTMLElement | null = null;
	private frame = 0;
	private crawlUrl = DEFAULT_START_PAGE;
	private crawlUrlEdited = false;
	private crawlCode = "";
	private crawlTitle = "";
	private probeTimer: number | null = null;
	private probeSeq = 0;
	private probedUrl: string | null = null;
	private probing = false;
	private probeError: string | null = null;
	private catalog: StartPageCatalog | null = null;
	private catalogSelected = new Set<string>();
	/** Nextcloud switches the user changed, by the keys of `catalogSelected`. The others follow the selection. */
	private catalogShared = new Map<string, boolean>();
	private catalogExpanded = new Set<string>();
	private catalogEl: HTMLElement | null = null;
	private metaFieldsEl: HTMLElement | null = null;
	private crawlBtnEl: HTMLButtonElement | null = null;
	private additionalOpen = false;
	private additionalSummaryEl: HTMLElement | null = null;
	private cancelBatch = false;
	private lastMoodleState = "";

	constructor(leaf: WorkspaceLeaf, deps: StartDeps) {
		super(leaf);
		this.deps = deps;
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Home";
	}

	getIcon(): string {
		return "house";
	}

	private configuredStartPage(): string {
		return this.deps.startPage?.() || DEFAULT_START_PAGE;
	}

	private currentCrawlSettings(): CrawlSettingsState {
		if (this.deps.crawlSettings) return this.deps.crawlSettings();
		const backend = this.deps.backend();
		return {
			depth: backend.depth ?? 1,
			allowUrls: [...(backend.allowUrls ?? DEFAULT_ALLOWED_URLS)],
			allowTypes: [...(backend.allowTypes ?? DEFAULT_ALLOWED_TYPES)],
			cleanNames: backend.cleanNames,
		};
	}

	private async saveCrawlSettings(patch: Partial<CrawlSettingsState>): Promise<void> {
		if (this.deps.updateCrawlSettings) {
			await this.deps.updateCrawlSettings(patch);
		}
		this.updateAdditionalSummary();
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("fit-tracker", "fit-start");
		this.remember = this.deps.rememberDevice();
		this.crawlUrl = this.configuredStartPage();
		this.crawlUrlEdited = false;
		this.lastMoodleState = this.deps.moodle.state;
		this.register(
			this.deps.moodle.subscribe(() => {
				const prev = this.lastMoodleState;
				this.lastMoodleState = this.deps.moodle.state;
				this.render();
				if (prev !== this.lastMoodleState && (this.lastMoodleState === "connected" || this.lastMoodleState === "disconnected")) {
					this.scheduleProbeStartPage(0, true);
				}
			}),
		);
		this.render();
		await this.refresh();
		this.scheduleProbeStartPage(0, true);
	}

	async onClose(): Promise<void> {
		if (this.frame) window.cancelAnimationFrame(this.frame);
		this.clearProbeTimer();
		this.probeSeq++;
		this.cancelBatch = true;
		this.run?.cancel();
		this.contentEl.empty();
	}

	private clearProbeTimer(): void {
		if (this.probeTimer !== null) {
			window.clearTimeout(this.probeTimer);
			this.probeTimer = null;
		}
	}

	/**
	 * Debounced probe of the start page URL to check whether it exposes a semester -> subject structure.
	 * Updates only the catalog section & CTA button in place so typing in the URL field never loses focus.
	 */
	private scheduleProbeStartPage(delayMs = PROBE_DEBOUNCE_MS, force = false): void {
		this.clearProbeTimer();
		// Opening Home asks no server for a list that nobody looks at.
		if (!this.addShown()) return;
		const normalized = normalizeStartPage(this.crawlUrl);
		if (!normalized) {
			this.probeSeq++;
			this.probing = false;
			this.probedUrl = null;
			this.probeError = null;
			this.catalog = null;
			this.catalogSelected.clear();
			this.catalogShared.clear();
			this.catalogExpanded.clear();
			this.renderCatalogSection();
			return;
		}
		if (!force && normalized === this.probedUrl && !this.probing) return;
		if (normalized !== this.probedUrl) {
			this.catalog = null;
			this.catalogSelected.clear();
			this.catalogShared.clear();
			this.catalogExpanded.clear();
			this.probeError = null;
		}
		if (delayMs <= 0) {
			void this.runProbeStartPage(normalized);
			return;
		}
		this.probeTimer = window.setTimeout(() => {
			this.probeTimer = null;
			void this.runProbeStartPage(normalized);
		}, delayMs);
	}

	private async runProbeStartPage(url: string): Promise<void> {
		const seq = ++this.probeSeq;
		this.probing = true;
		this.probeError = null;
		this.renderCatalogSection();
		try {
			const moodle = this.deps.moodle.state === "connected" ? await this.deps.moodle.payload().catch(() => null) : null;
			const session = withSiteCookies(moodle, await this.siteCookies());
			const result = await this.deps.backend().probeStartPage(session, url);
			if (seq !== this.probeSeq) return;
			const changed = this.probedUrl !== url || !this.catalog?.structured;
			this.probedUrl = url;
			this.probing = false;
			this.catalog = result;
			if (changed) {
				this.catalogSelected.clear();
				this.catalogShared.clear();
				this.catalogExpanded.clear();
			}
			this.renderCatalogSection();
		} catch (error) {
			if (seq !== this.probeSeq) return;
			this.probing = false;
			this.probedUrl = url;
			this.catalog = null;
			this.catalogSelected.clear();
			this.catalogShared.clear();
			this.catalogExpanded.clear();
			this.probeError = error instanceof Error ? error.message : String(error);
			this.renderCatalogSection();
		}
	}

	private addShown(): boolean {
		return this.addOpen ?? this.subjects?.length === 0;
	}

	/** Re-read semesters and subjects. */
	async refresh(): Promise<void> {
		const prevUrl = this.crawlUrl;
		if (!this.crawlUrlEdited) this.crawlUrl = this.configuredStartPage();
		try {
			const backend = this.deps.backend();
			this.semesters = semesterOptions(await backend.listSemesters(), this.deps.semester());
			this.semester = pickSemester(this.semesters, this.deps.semester() || this.semester);
			await this.loadSubjects();
		} catch (error) {
			this.listError = describeError(error);
		}
		this.render();
		if (this.crawlUrl !== prevUrl) {
			this.scheduleProbeStartPage(0, true);
		}
	}

	/** Generic BFS crawl from the start page URL — or batch-fetches every selected subject from a detected catalog. */
	async startCrawl(): Promise<void> {
		if (isActive(this.activity)) return;
		this.error = null;
		this.plan = null;
		this.result = null;
		this.cancelBatch = false;

		if (this.catalog?.structured && this.catalogPicked().size > 0) {
			await this.startCatalogCrawl();
			return;
		}

		const url = normalizeStartPage(this.crawlUrl);
		if (!url) {
			this.error = { code: "usage", title: "Invalid start page URL", message: "Enter a valid http:// or https:// URL." };
			this.render();
			return;
		}
		const dest = crawlDestination(this.deps.workspaceRoot(), this.semester, this.crawlCode, this.crawlTitle, url);
		if (!dest.ok) {
			this.error = { code: "usage", title: "Cannot start crawl", message: dest.message };
			this.render();
			return;
		}

		const semester = this.semester;
		this.activity = startActivity("crawl", activitySubject(dest.code, dest.title));
		this.render();
		try {
			const moodle = this.deps.moodle.state === "connected" ? await this.deps.moodle.payload().catch(() => null) : null;
			const session = withSiteCookies(moodle, await this.siteCookies());
			const run = this.begin(
				this.deps.backend().crawl(session, url, dest.destination, dest.code, dest.title, (e) => this.onEvent(e)),
			);
			await run.done;
		} catch (error) {
			if (!(error instanceof BackendError && error.code === "partial")) {
				if (error instanceof BackendError && error.code === "auth_expired") this.deps.moodle.expired();
				this.failActivity(error);
				this.run = null;
				this.render();
				return;
			}
		}
		this.run = null;
		if (!(await this.retrySignIns(semester, dest.code, dest.code))) {
			this.render();
			return;
		}
		const snapshot = await this.deps
			.backend()
			.listItems(semester, dest.code)
			.catch(() => null);
		const subject: ImportedSubject = {
			semester,
			code: dest.code,
			manifest: snapshot?.subject.manifest ?? `${dest.destination}/${dest.code}.toml`,
			source: "import",
		};
		this.result = { outcome: importOutcome(snapshot), subject };
		const base = this.activity ?? startActivity("crawl");
		this.activity = finishActivity(base, "done");
		await this.loadSubjects();
		await this.notifyImported(subject);
		this.render();
	}

	/** Whether the next Fetch also downloads the subject's Nextcloud materials. */
	private wantsShared(key: string, code: string): boolean {
		return (this.catalogShared.get(key) ?? this.catalogSelected.has(key)) && this.sharedFolder(code) !== null;
	}

	private sharedFolder(code: string): { name: string; size: number } | null {
		const { shared } = this.deps;
		return shared?.connected() ? shared.folderOf(this.semester, code) : null;
	}

	/** Catalog subjects the next Fetch does something for. */
	private catalogPicked(): Set<string> {
		return new Set([...this.catalogSelected, ...[...this.catalogShared].flatMap(([key, on]) => (on ? [key] : []))]);
	}

	/** Sequentially crawls every subject selected in the catalog, then downloads the selected Nextcloud materials. */
	private async startCatalogCrawl(): Promise<void> {
		if (!this.catalog) return;
		// Known already, unless Fetch comes right after the page opens.
		await this.deps.shared?.check(this.semester);
		const resolved = selectedCatalogTargets(this.catalog, this.catalogPicked(), this.deps.workspaceRoot(), this.semester);
		if (!resolved.ok) {
			this.error = { code: "usage", title: "Cannot fetch selected subjects", message: resolved.message };
			this.render();
			return;
		}

		const picked = resolved.targets;
		const targets = picked.filter(({ key }) => this.catalogSelected.has(key));
		const sharedTargets = picked.filter(({ key, code }) => this.wantsShared(key, code));
		const moodle = this.deps.moodle.state === "connected" ? await this.deps.moodle.payload().catch(() => null) : null;
		const session = withSiteCookies(moodle, await this.siteCookies());
		let lastSubject: ImportedSubject | null = null;
		let lastSnapshot = null;
		let importedCount = 0;

		for (let i = 0; i < targets.length; i++) {
			if (this.cancelBatch) {
				const base = this.activity ?? startActivity("crawl");
				this.activity = finishActivity(base, "cancelled");
				this.render();
				return;
			}
			const target = targets[i]!;
			const prefix = targets.length > 1 ? `[${i + 1}/${targets.length}] ` : "";
			this.activity = startActivity("crawl", `${prefix}${activitySubject(target.code, target.title) ?? target.code}`);
			this.render();

			try {
				const run = this.begin(
					this.deps.backend().crawl(session, target.url, target.destination, target.code, target.title, (e) => this.onEvent(e)),
				);
				await run.done;
			} catch (error) {
				if (!(error instanceof BackendError && error.code === "partial")) {
					if (error instanceof BackendError && error.code === "auth_expired") this.deps.moodle.expired();
					this.failActivity(error);
					this.run = null;
					this.render();
					return;
				}
			}
			this.run = null;
			if (!(await this.retrySignIns(target.semester, target.code, target.code))) {
				this.render();
				return;
			}
			const snapshot = await this.deps
				.backend()
				.listItems(target.semester, target.code)
				.catch(() => null);
			const subject: ImportedSubject = {
				semester: target.semester,
				code: target.code,
				manifest: snapshot?.subject.manifest ?? `${target.destination}/${target.code}.toml`,
				source: "import",
			};
			lastSubject = subject;
			lastSnapshot = snapshot;
			importedCount += 1;
			await this.notifyImported(subject);
		}

		for (const { semester, code } of sharedTargets) {
			this.activity = startActivity("nextcloud", `${code} Nextcloud`);
			this.render();
			try {
				if (this.cancelBatch) throw new BackendError("cancelled", "cancelled", "nextcloud-sync");
				await this.begin(this.deps.shared!.fetch(semester, code, (e) => this.onEvent(e))).done;
			} catch (error) {
				this.failActivity(error);
				this.run = null;
				this.render();
				return;
			}
			this.run = null;
		}

		if (lastSubject) {
			const outcome = importOutcome(lastSnapshot);
			if (importedCount > 1) {
				outcome.headline = `${importedCount} subjects imported`;
			}
			this.result = { outcome, subject: lastSubject };
		}
		const base = this.activity ?? startActivity("crawl");
		this.activity = finishActivity(base, "done", {
			summary: picked.length > 1 ? `${picked.length} subjects fetched` : undefined,
		});
		await this.refresh();
	}

	private async loadSubjects(): Promise<void> {
		const semester = this.semester;
		this.listError = null;
		if (!isSemester(semester)) {
			this.subjects = [];
			return;
		}
		try {
			const subjects = await this.deps.backend().listSubjects(semester);
			// Another semester may be chosen meanwhile.
			if (semester === this.semester) this.subjects = subjects;
		} catch (error) {
			if (semester === this.semester) this.listError = describeError(error);
		}
	}

	// ---- flows ----

	private begin<T>(run: EventRun<T>): EventRun<T> {
		this.run = run;
		this.blocked = [];
		this.otherFailures = 0;
		return run;
	}

	private siteCookies(): Promise<ElectronCookie[]> {
		return this.deps.siteCookies ? this.deps.siteCookies() : Promise.resolve([]);
	}

	/**
	 * Opens a sign-in tab for each third-party site that blocked links of the last run, then imports those links again
	 * with the cookies it collected. False when a retry failed; its error is shown.
	 */
	private async retrySignIns(semester: string, code: string, context: string): Promise<boolean> {
		const requests = signInRequests(this.blocked);
		this.blocked = [];
		if (!this.deps.signIn) return true;
		for (const request of requests) {
			if (!(await this.deps.signIn(request, context))) continue;
			this.activity = startActivity("links-import", code);
			this.render();
			const urls = request.links.map((link) => link.url);
			try {
				const moodle = urls.some((url) => url.startsWith(`${MOODLE_ORIGIN}/`)) ? await this.deps.moodle.payload() : null;
				const session = withSiteCookies(moodle, await this.siteCookies());
				await this.begin(this.deps.backend().importLinks(session, semester, code, urls, (e) => this.onEvent(e))).done;
			} catch (error) {
				if (error instanceof BackendError && error.code === "auth_expired") this.deps.moodle.expired();
				this.failActivity(error);
				this.run = null;
				return false;
			} finally {
				this.blocked = [];
			}
			this.run = null;
		}
		return true;
	}

	private onEvent(event: ImportEvent): void {
		if (event.event === "file" && event.outcome === "failed") {
			if (event.sign_in !== undefined) this.blocked.push(event);
			else this.otherFailures += 1;
		}
		if (!this.activity) return;
		this.activity = reduceEvent(this.activity, event);
		// Events can arrive in the hundreds; paint at most once per frame.
		if (!this.frame) {
			this.frame = window.requestAnimationFrame(() => {
				this.frame = 0;
				this.renderLive();
			});
		}
	}

	private failActivity(error: unknown): void {
		const model = describeError(error);
		const base = this.activity ?? startActivity("local-folder");
		if (model.code === "cancelled") {
			this.activity = finishActivity(base, "cancelled");
		} else {
			this.activity = finishActivity(base, "failed", { error: model.message });
			this.error = model;
		}
	}

	private cancelRun(): void {
		this.cancelBatch = true;
		if (!this.run || !this.activity) return;
		this.run.cancel();
		this.activity = markCancelling(this.activity);
		this.renderLive();
	}

	private chooseFolder(): void {
		if (isActive(this.activity)) return;
		const folders = this.app.vault
			.getAllLoadedFiles()
			.filter((file): file is TFolder => file instanceof TFolder)
			.map((folder) => folder.path);
		new FolderModal(this.app, vaultFolderChoices(folders), (path) => void this.startPlan(path)).open();
	}

	private async startPlan(vaultRelative: string): Promise<void> {
		if (isActive(this.activity)) return;
		this.error = null;
		this.plan = null;
		this.result = null;
		const arg = folderArg(this.deps.workspaceRoot(), this.deps.vaultBasePath(), vaultRelative);
		if (!arg.ok) {
			this.error = { code: "usage", title: "Cannot add this folder", message: arg.message };
			this.render();
			return;
		}
		if (!isSemester(this.semester)) {
			this.error = { code: "usage", title: "Choose a semester first", message: "Pick or add a semester, then choose the folder again." };
			this.render();
			return;
		}
		const semester = this.semester;
		this.activity = startActivity("local-folder");
		this.render();
		try {
			const run = this.begin(
				this.deps.backend().adoptEvents({ semester, folder: arg.folder, apply: false }, (e) => this.onEvent(e)),
			);
			const { result } = await run.done;
			this.plan = {
				vaultRelative,
				semester,
				result,
				model: planModel(result, semester),
				code: result.code ?? "",
				title: result.title ?? "",
				errors: {},
			};
			this.activity = null;
		} catch (error) {
			this.failActivity(error);
		} finally {
			this.run = null;
		}
		this.render();
	}

	private async applyPlan(): Promise<void> {
		const plan = this.plan;
		if (!plan || isActive(this.activity)) return;
		const check = checkCodeTitle({ code: plan.code, title: plan.title }, plan.model.needs);
		if (!check.valid) {
			plan.errors = check.errors;
			this.renderLive();
			return;
		}
		const folder = folderArg(this.deps.workspaceRoot(), this.deps.vaultBasePath(), plan.vaultRelative);
		if (!folder.ok) return;
		this.error = null;
		const code = plan.model.needs.includes("code") ? check.code : plan.result.code;
		const title = plan.model.needs.includes("title") ? check.title : plan.result.title;
		this.activity = startActivity("local-folder", activitySubject(code, title));
		this.plan = null;
		this.render();
		try {
			const run = this.begin(
				this.deps.backend().adoptEvents(
					{
						semester: plan.semester,
						folder: folder.folder,
						apply: true,
						baseSha256: plan.result.base_sha256,
						code: plan.model.needs.includes("code") ? check.code : undefined,
						title: plan.model.needs.includes("title") ? check.title : undefined,
					},
					(e) => this.onEvent(e),
				),
			);
			const { result } = await run.done;
			const done = this.activity ?? startActivity("local-folder");
			this.activity = finishActivity(
				{ ...done, subject: activitySubject(result.code, result.title) ?? done.subject },
				"done",
				{ rows: adoptRows(result), summary: adoptSummary(result) },
			);
			await this.loadSubjects();
			if (result.manifest) {
				await this.notifyImported({
					semester: plan.semester,
					code: result.code ?? manifestCode(result.manifest),
					manifest: result.manifest,
					source: "adopt",
				});
			}
		} catch (error) {
			this.failActivity(error);
			// The plan is still useful after a failed or cancelled apply: let the user retry or re-plan.
			this.plan = plan;
		} finally {
			this.run = null;
		}
		this.render();
	}

	/** Import a saved Moodle page into a new subject folder inside the selected semester. */
	async startSavedImport(html: string, folderName: string): Promise<void> {
		if (isActive(this.activity)) return;
		this.error = null;
		this.plan = null;
		this.result = null;
		const destination = savedImportDestination(this.deps.workspaceRoot(), this.semester, folderName);
		if (!destination.ok) {
			this.error = { code: "usage", title: "Cannot import this page", message: destination.message };
			this.render();
			return;
		}
		const semester = this.semester;
		this.activity = startActivity("saved-import", folderName.trim());
		this.render();
		try {
			const run = this.begin(
				this.deps.backend().importSaved(html, destination.destination, (e) => this.onEvent(e)),
			);
			const { result } = await run.done;
			const code = manifestCode(result.manifest);
			const subject: ImportedSubject = { semester, code, manifest: result.manifest, source: "import" };
			const snapshot = await this.deps
				.backend()
				.listItems(semester, code)
				.catch(() => null);
			const outcome = importOutcome(snapshot);
			this.result = { outcome, subject };
			const base = this.activity ?? startActivity("saved-import");
			this.activity = finishActivity(
				{ ...base, subject: activitySubject(code, snapshot?.subject.title ?? null) ?? base.subject },
				"done",
			);
			await this.loadSubjects();
			await this.notifyImported(subject);
		} catch (error) {
			this.failActivity(error);
		} finally {
			this.run = null;
		}
		this.render();
	}

	private async notifyImported(subject: ImportedSubject): Promise<void> {
		try {
			await this.deps.onImported(subject);
		} catch (error) {
			new Notice(`Imported ${subject.code}, but updating notes failed: ${describeError(error).message}`);
		}
	}

	private async chooseSemester(value: string): Promise<void> {
		if (value === ADD_SEMESTER) {
			this.addingSemester = true;
			this.render();
			return;
		}
		await this.useSemester(value);
	}

	private async useSemester(value: string): Promise<void> {
		this.addingSemester = false;
		this.semester = value;
		if (value && !this.semesters.includes(value)) this.semesters = semesterOptions(this.semesters, value);
		this.error = null;
		this.plan = null;
		this.result = null;
		this.subjects = null;
		await this.deps.setSemester?.(value);
		await this.loadSubjects();
		this.render();
		this.scheduleProbeStartPage(0); // "Add material" opens by itself for an empty semester
	}

	// ---- rendering ----

	private render(): void {
		const root = this.contentEl;
		root.empty();
		const body = root.createDiv({ cls: "fit-start-body" });

		const heading = body.createDiv({ cls: "fit-start-heading" });
		const titles = heading.createDiv({ cls: "fit-start-titles" });
		this.renderSemester(titles.createEl("h1", { cls: "fit-start-title" }));
		const progress = semesterProgress(this.subjects ?? []);
		if (progress) titles.createDiv({ text: progress, cls: "fit-start-subtitle" });
		const actions = heading.createDiv({ cls: "fit-start-actions" });
		const shown = this.addShown();
		const add = actions.createEl("button", {
			cls: "fit-start-icon-button",
			attr: { type: "button", "aria-expanded": String(shown) },
		});
		setIcon(add.createSpan({ cls: "fit-start-button-icon" }), shown ? "chevron-up" : "plus");
		add.createSpan({ text: "Add material" });
		this.addEl = add;
		add.addEventListener("click", () => {
			this.addOpen = !shown;
			this.render();
			this.addEl?.focus();
			this.scheduleProbeStartPage(0, true);
		});
		if (this.deps.openMap) {
			const map = actions.createEl("button", { cls: "fit-start-icon-button mod-cta", attr: { type: "button" } });
			setIcon(map.createSpan({ cls: "fit-start-button-icon" }), "network");
			map.createSpan({ text: "Study map" });
			const codes = (this.subjects ?? []).map(({ code }) => code);
			map.disabled = codes.length === 0;
			map.addEventListener("click", () => this.deps.openMap?.(this.semester, codes));
		}

		this.catalogEl = null;
		if (shown) {
			const sources = body.createDiv({ cls: "fit-start-sources" });
			this.renderCrawl(sources);
			this.renderLocal(sources);
		}

		this.live = body.createDiv({ cls: "fit-start-live" });
		this.renderLive();
		this.subjectsEl = body.createDiv({ cls: "fit-start-subjects" });
		this.renderSubjects();
	}

	private renderSubjects(): void {
		const host = this.subjectsEl;
		if (!host) return;
		host.empty();
		this.sharedEls = null;
		const { semester, subjects } = this;
		// Without a semester there is nothing to ask the share about.
		const shared = semester ? this.deps.shared : undefined;
		if (this.listError) this.renderError(host, this.listError);
		else if (subjects === null) host.createDiv({ text: "Reading your subjects\u2026", cls: "fit-start-muted" });
		else if (subjects.length === 0) {
			host.createDiv({
				text: semester ? "No subjects in this semester yet. Get them from Moodle or from a folder above." : "Add a semester to start.",
				cls: "fit-start-muted",
			});
		}
		const notice = host.createDiv();
		const rows: { el: HTMLElement; code: string }[] = [];
		const list = host.createEl("ul", { cls: "fit-start-subject-list" });
		subjects?.forEach(({ code, title, progress }, i) => {
			const row = list.createEl("li", { cls: `fit-start-subject is-color-${i % GROUP_PALETTE_SIZE}` });
			const open = row.createEl("button", { cls: "fit-start-subject-open", attr: { type: "button", title: "Open on the study map" } });
			open.addEventListener("click", () => this.deps.openCourse?.({ semester, code }));
			open.createSpan({ text: code, cls: "fit-start-subject-code" });
			open.createSpan({ text: title, cls: "fit-start-subject-title" });
			const percent = progress.percent === null ? null : toNumber(progress.percent);
			const bar = open.createSpan({ cls: "fit-start-subject-bar" });
			bar.createSpan({ cls: "fit-start-subject-fill" }).style.setProperty("--fit-fill", `${Math.max(0, Math.min(100, percent ?? 0))}%`);
			open.createSpan({ text: percent === null ? "Not rated" : `${percent}%`, cls: `fit-start-subject-percent${percent === null ? " is-unrated" : ""}` });
			const unrated = toNumber(progress.unrated_items);
			const items = toNumber(progress.rated_items) + unrated;
			open.createSpan({
				text: `${items} ${items === 1 ? "item" : "items"}${unrated > 0 && percent !== null ? `, ${unrated} not rated yet` : ""}`,
				cls: "fit-start-subject-meta",
			});
			rows.push({ el: row.createDiv({ cls: "fit-start-subject-shared" }), code });
		});
		// Shared materials of subjects that are not in the semester.
		const others = shared?.connected() ? this.deps.backend().separateCodes().filter((code) => !subjects?.some((s) => s.code === code)) : [];
		for (const code of others) {
			const row = list.createEl("li", { cls: "fit-start-subject" });
			row.createDiv({ text: code, cls: "fit-start-subject-code" });
			rows.push({ el: row.createDiv({ cls: "fit-start-subject-shared" }), code });
		}
		const refresh = host.createEl("button", { text: "Refresh", cls: "fit-start-link", attr: { type: "button" } });
		refresh.addEventListener("click", () => {
			void this.refresh();
			// Only this button asks the server again; everything else uses the last answer.
			void shared?.check(semester, true);
		});
		if (!shared) return;
		this.sharedEls = { notice, rows };
		this.paintShared();
	}

	/** Something new is known about the Nextcloud share: draw only what shows it, so a form keeps the focus. */
	sharedChanged(): void {
		this.renderCatalogSection();
		this.paintShared();
	}

	private paintShared(): void {
		const { shared } = this.deps;
		if (!shared || !this.sharedEls) return;
		this.sharedEls.notice.empty();
		shared.renderNotice(this.sharedEls.notice, this.semester);
		for (const { el, code } of this.sharedEls.rows) {
			el.empty();
			shared.renderRow(el, this.semester, code);
		}
	}

	private renderSemester(parent: HTMLElement): void {
		const holder = parent.createDiv({ cls: "fit-start-semester" });
		if (this.addingSemester) {
			const input = holder.createEl("input", {
				type: "text",
				cls: "fit-start-semester-input",
				attr: { placeholder: "2026-2027/winter", "aria-label": "Semester, YEAR/TERM" },
			});
			const use = () => {
				const value = input.value.trim();
				if (isSemester(value)) void this.useSemester(value);
				else input.addClass("is-invalid");
			};
			input.addEventListener("keydown", (event) => {
				if (event.key === "Enter") use();
				else if (event.key === "Escape") {
					this.addingSemester = false;
					this.render();
				}
			});
			holder.createEl("button", { text: "Use", cls: "mod-cta" }).addEventListener("click", use);
			window.setTimeout(() => input.focus(), 0);
			return;
		}
		const dropdown = new DropdownComponent(holder);
		if (this.semesters.length === 0) dropdown.addOption("", "Choose semester");
		for (const semester of this.semesters) dropdown.addOption(semester, semesterLabel(semester));
		dropdown.addOption(ADD_SEMESTER, "Add semester\u2026");
		dropdown.setValue(this.semester);
		dropdown.selectEl.addClass("fit-start-semester-select");
		dropdown.selectEl.setAttr("aria-label", "Semester");
		dropdown.onChange((value) => void this.chooseSemester(value));
	}

	private renderCrawl(parent: HTMLElement): void {
		const moodle = this.deps.moodle;
		const card = parent.createDiv({ cls: "fit-start-card fit-start-moodle" });

		const head = card.createDiv({ cls: "fit-start-card-head" });
		const titleWrap = head.createDiv({ cls: "fit-start-card-head is-start" });
		setIcon(titleWrap.createSpan({ cls: "fit-start-card-icon" }), "globe");
		titleWrap.createEl("h3", { text: "From Moodle or a web page", cls: "fit-start-card-title" });

		if (moodle.state === "connected") {
			const status = head.createDiv({ cls: "fit-start-connection" });
			status.createSpan({ cls: "fit-start-dot" });
			status.createSpan({ text: this.remember ? "VUT signed in \u00b7 Remembered" : "VUT signed in", cls: "fit-start-small fit-start-done" });
			status
				.createEl("button", { text: "Disconnect", cls: "fit-start-link fit-start-small" })
				.addEventListener("click", () => void moodle.disconnect());
		} else {
			head.createSpan({ text: moodle.message, cls: "fit-start-small fit-start-muted" });
			// First, because Moodle shows no subjects without it.
			const signIn = card.createDiv({ cls: "fit-start-actions" });
			const login = signIn.createEl("button", {
				text: moodle.state === "expired" ? "Reconnect VUT" : "Sign in to VUT Moodle",
			});
			login.disabled = moodle.state === "connecting" || isActive(this.activity);
			login.addEventListener("click", () => void moodle.connect(this.remember));
			if (moodle.state === "expired") {
				signIn.createEl("button", { text: "Disconnect" }).addEventListener("click", () => void moodle.disconnect());
			}
			const remember = signIn.createDiv({ cls: "fit-start-remember" });
			const toggle = new ToggleComponent(remember).setValue(this.remember).onChange((value) => {
				this.remember = value;
			});
			toggle.toggleEl.setAttr("aria-label", "Remember this device");
			remember.createSpan({ text: "Remember this device", cls: "fit-start-small fit-start-muted" });
		}

		const form = card.createDiv({ cls: "fit-start-fields" });
		const urlField = form.createEl("label", { cls: "fit-start-field" });
		const urlLabelRow = urlField.createDiv({ cls: "fit-start-row" });
		urlLabelRow.createSpan({ text: "Start page URL", cls: "fit-start-small fit-start-strong" });
		if (this.crawlUrl !== this.configuredStartPage()) {
			urlLabelRow
				.createEl("button", { text: "Reset to default", cls: "fit-start-link is-small", attr: { type: "button" } })
				.addEventListener("click", () => {
					this.crawlUrl = this.configuredStartPage();
					this.crawlUrlEdited = false;
					this.render();
					this.scheduleProbeStartPage(0, true);
				});
		}
		const urlInput = urlField.createEl("input", {
			type: "text",
			attr: { inputmode: "url", placeholder: DEFAULT_START_PAGE, "aria-label": "Start page URL" },
		});
		urlInput.value = this.crawlUrl;
		urlInput.disabled = isActive(this.activity);
		urlInput.addEventListener("input", () => {
			this.crawlUrl = urlInput.value;
			this.crawlUrlEdited = true;
			this.scheduleProbeStartPage(PROBE_DEBOUNCE_MS);
		});
		urlInput.addEventListener("change", () => {
			this.scheduleProbeStartPage(0);
		});
		urlInput.addEventListener("keydown", (event) => {
			if (event.key === "Enter") void this.startCrawl();
		});

		this.catalogEl = form.createDiv({ cls: "fit-start-catalog-host" });

		const metaFields = form.createDiv({ cls: "fit-start-fields-row" });
		this.metaFieldsEl = metaFields;
		const codeField = metaFields.createEl("label", { cls: "fit-start-field" });
		codeField.createSpan({ text: "Subject code", cls: "fit-start-small fit-start-strong" });
		const codeInput = codeField.createEl("input", {
			type: "text",
			attr: { placeholder: defaultCrawlCode(this.crawlUrl), "aria-label": "Subject code" },
		});
		codeInput.value = this.crawlCode;
		codeInput.disabled = isActive(this.activity);
		codeInput.addEventListener("input", () => {
			this.crawlCode = codeInput.value;
		});
		codeInput.addEventListener("keydown", (event) => {
			if (event.key === "Enter") void this.startCrawl();
		});

		const titleField = metaFields.createEl("label", { cls: "fit-start-field" });
		titleField.createSpan({ text: "Subject title (optional)", cls: "fit-start-small fit-start-strong" });
		const titleInput = titleField.createEl("input", {
			type: "text",
			attr: { placeholder: "Derived from start page if empty", "aria-label": "Subject title" },
		});
		titleInput.value = this.crawlTitle;
		titleInput.disabled = isActive(this.activity);
		titleInput.addEventListener("input", () => {
			this.crawlTitle = titleInput.value;
		});
		titleInput.addEventListener("keydown", (event) => {
			if (event.key === "Enter") void this.startCrawl();
		});

		this.renderAdditionalSettings(card);

		const actions = card.createDiv({ cls: "fit-start-actions" });
		const crawlBtn = actions.createEl("button", { text: "Fetch", cls: "mod-cta" });
		crawlBtn.disabled = isActive(this.activity);
		crawlBtn.addEventListener("click", () => void this.startCrawl());
		this.crawlBtnEl = crawlBtn;

		this.renderCatalogSection();
	}

	private updateCrawlButton(): void {
		const count = this.catalog?.structured ? this.catalogPicked().size : 0;
		if (this.crawlBtnEl) {
			if (count > 0) {
				this.crawlBtnEl.setText(`Fetch ${count} ${count === 1 ? "subject" : "subjects"}`);
			} else {
				this.crawlBtnEl.setText("Fetch this page");
			}
		}
		if (this.metaFieldsEl) {
			this.metaFieldsEl.toggleClass("is-hidden", count > 0);
		}
	}

	/** Draws the catalog again; also called when something new is known about the Nextcloud share. */
	renderCatalogSection(): void {
		const host = this.catalogEl;
		if (!host) return;
		host.empty();
		this.updateCrawlButton();

		// Always show a container so the section is visible
		const statusHost = host.createDiv({ cls: "fit-start-catalog-host-inner" });

		if (this.probing) {
			const row = statusHost.createDiv({ cls: "fit-start-catalog-status fit-start-row" });
			row.createSpan({ text: "Checking start page for semesters and subjects\u2026", cls: "fit-start-small fit-start-muted" });
			row.createSpan({ cls: "fit-start-spinner" });
			return;
		}

		if (this.catalog?.requires_auth) {
			const row = statusHost.createDiv({ cls: "fit-start-catalog-status fit-start-row" });
			row.createSpan({
				text:
					this.deps.moodle.state === "connected"
						? "Start page requested sign-in."
						: "Sign in to VUT Moodle to detect semesters and subjects from this page.",
				cls: "fit-start-small fit-start-muted",
			});
			row
				.createEl("button", { text: "Re-check", cls: "fit-start-link is-small", attr: { type: "button" } })
				.addEventListener("click", () => this.scheduleProbeStartPage(0, true));
			return;
		}

		if (this.probeError) {
			const row = statusHost.createDiv({ cls: "fit-start-catalog-status fit-start-row" });
			row.createSpan({ text: `This page cannot be read: ${this.probeError}`, cls: "fit-start-small fit-start-attention" });
			row.createEl("button", { text: "Retry", cls: "fit-start-link is-small", attr: { type: "button" } })
				.addEventListener("click", () => this.scheduleProbeStartPage(0, true));
			return;
		}

		if (!this.catalog?.structured || this.catalog.semesters.length === 0) {
			const row = statusHost.createDiv({ cls: "fit-start-catalog-status fit-start-small fit-start-muted" });
			row.createSpan({ text: "This page has no list of semesters and subjects. You can fetch it as one subject." });
			row.createEl("button", { text: "Re-check", cls: "fit-start-link is-small", attr: { type: "button" } })
				.addEventListener("click", () => this.scheduleProbeStartPage(0, true));
			return;
		}

		const box = statusHost.createDiv({ cls: "fit-start-catalog" });
		const header = box.createDiv({ cls: "fit-start-catalog-head" });
		const totalSubjects = this.catalog.semesters.reduce((sum, s) => sum + s.subjects.length, 0);
		const selectedCount = this.catalogSelected.size;
		header.createSpan({
			text:
				selectedCount > 0
					? `Select material (${selectedCount} of ${totalSubjects} selected)`
					: `Select material (${this.catalog.semesters.length} ${this.catalog.semesters.length === 1 ? "semester" : "semesters"})`,
			cls: "fit-start-small fit-start-strong",
		});
		const sharedSize = this.catalog.semesters
			.flatMap((sem) => sem.subjects.map((subj) => ({ key: catalogSubjectKey(sem.id, subj.url), code: catalogCode(subj) })))
			.reduce((sum, { key, code }) => sum + (this.wantsShared(key, code) ? this.sharedFolder(code)!.size : 0), 0);
		if (sharedSize > 0) header.createSpan({ text: `Nextcloud up to ${formatBytes(sharedSize)}`, cls: "fit-start-small fit-start-muted" });
		const headerActions = header.createDiv({ cls: "fit-start-catalog-actions" });
		if (this.catalogPicked().size > 0) {
			headerActions
				.createEl("button", { text: "Clear", cls: "fit-start-link is-small", attr: { type: "button" } })
				.addEventListener("click", () => {
					this.catalogSelected.clear();
					this.catalogShared.clear();
					this.renderCatalogSection();
				});
		}
		headerActions
			.createEl("button", { text: "Refresh", cls: "fit-start-link is-small", attr: { type: "button" } })
			.addEventListener("click", () => this.scheduleProbeStartPage(0, true));

		const list = box.createDiv({ cls: "fit-start-catalog-list" });
		const disabled = isActive(this.activity);

		for (const sem of this.catalog.semesters) {
			const state = semesterCheckState(sem, this.catalogSelected);
			const expanded = this.catalogExpanded.has(sem.id);
			const semEl = list.createDiv({ cls: `fit-start-catalog-semester${expanded ? " is-expanded" : ""}` });
			const semHead = semEl.createDiv({ cls: "fit-start-catalog-sem-head" });

			const semCheck = semHead.createEl("input", {
				type: "checkbox",
				cls: "fit-start-catalog-check",
				attr: { "aria-label": `Select all subjects in ${sem.title}` },
			});
			semCheck.checked = state === "all";
			semCheck.indeterminate = state === "some";
			semCheck.disabled = disabled;
			semCheck.addEventListener("change", () => {
				const next = toggleSemesterSelection(sem, this.catalogSelected, this.catalogExpanded, semCheck.checked);
				this.catalogSelected = next.selected;
				this.catalogExpanded = next.expanded;
				this.renderCatalogSection();
			});

			const toggleBtn = semHead.createEl("button", {
				cls: "fit-start-catalog-sem-toggle",
				attr: { type: "button", "aria-expanded": String(expanded) },
			});
			setIcon(toggleBtn.createSpan({ cls: "fit-start-catalog-chevron" }), expanded ? "chevron-down" : "chevron-right");
			toggleBtn.createSpan({ text: sem.title, cls: "fit-start-catalog-sem-title" });
			const pickedInSem = sem.subjects.filter((s) => this.catalogSelected.has(catalogSubjectKey(sem.id, s.url))).length;
			toggleBtn.createSpan({
				text: pickedInSem > 0 ? `${pickedInSem}/${sem.subjects.length}` : String(sem.subjects.length),
				cls: `fit-start-catalog-count${pickedInSem > 0 ? " is-selected" : ""}`,
			});
			toggleBtn.addEventListener("click", () => {
				if (this.catalogExpanded.has(sem.id)) this.catalogExpanded.delete(sem.id);
				else this.catalogExpanded.add(sem.id);
				this.renderCatalogSection();
			});

			if (expanded) {
				const subjectsEl = semEl.createDiv({ cls: "fit-start-catalog-subjects" });
				for (const subj of sem.subjects) {
					const key = catalogSubjectKey(sem.id, subj.url);
					const line = subjectsEl.createDiv({ cls: "fit-start-catalog-line" });
					const row = line.createEl("label", { cls: "fit-start-catalog-subject" });
					const boxEl = row.createEl("input", { type: "checkbox", cls: "fit-start-catalog-check" });
					boxEl.checked = this.catalogSelected.has(key);
					boxEl.disabled = disabled;
					boxEl.addEventListener("change", () => {
						if (boxEl.checked) this.catalogSelected.add(key);
						else this.catalogSelected.delete(key);
						this.renderCatalogSection();
					});
					if (subj.code) {
						row.createSpan({ text: subj.code, cls: "fit-start-catalog-code" });
					}
					row.createSpan({ text: subj.title, cls: "fit-start-catalog-subject-title" });
					const code = catalogCode(subj);
					const folder = this.sharedFolder(code);
					if (!folder) continue;
					const shared = line.createDiv({ cls: "fit-start-catalog-shared fit-start-small fit-start-muted" });
					shared.createSpan({ text: `Nextcloud ${formatBytes(folder.size)}` });
					new ToggleComponent(shared)
						.setValue(this.wantsShared(key, code))
						.setDisabled(disabled)
						.setTooltip(`Fetch the Nextcloud materials of ${code}`)
						.onChange((on) => {
							this.catalogShared.set(key, on);
							this.renderCatalogSection();
						});
				}
			}
		}

		const { shared } = this.deps;
		if (shared && !shared.connected()) {
			const hint = box.createDiv({ cls: "fit-start-row fit-start-small fit-start-muted" });
			hint.createSpan({ text: "Add the Nextcloud link in the settings to fetch shared materials too." });
			hint
				.createEl("button", { text: "Settings", cls: "fit-start-link is-small", attr: { type: "button" } })
				.addEventListener("click", () => this.deps.openSettings?.());
		}
	}

	private additionalSummaryText(): string {
		const s = this.currentCrawlSettings();
		const urlsCount = s.allowUrls.length;
		const typesCount = s.allowTypes.length;
		const suffix = s.cleanNames ? " \u00b7 Clean names" : "";
		return `Depth ${s.depth} \u00b7 ${urlsCount} URL ${urlsCount === 1 ? "rule" : "rules"} \u00b7 ${typesCount} ${typesCount === 1 ? "type" : "types"}${suffix}`;
	}

	private updateAdditionalSummary(): void {
		if (this.additionalSummaryEl) {
			this.additionalSummaryEl.setText(this.additionalSummaryText());
		}
	}

	private renderAdditionalSettings(card: HTMLElement): void {
		const settings = this.currentCrawlSettings();
		const details = card.createEl("details", { cls: "fit-start-additional" });
		details.open = this.additionalOpen;
		details.addEventListener("toggle", () => {
			this.additionalOpen = details.open;
		});

		const summary = details.createEl("summary", { cls: "fit-start-additional-summary" });
		const summaryLeft = summary.createSpan({ cls: "fit-start-additional-label" });
		setIcon(summaryLeft.createSpan({ cls: "fit-start-additional-icon" }), "sliders-horizontal");
		summaryLeft.createSpan({ text: "Additional settings" });
		this.additionalSummaryEl = summary.createSpan({
			text: this.additionalSummaryText(),
			cls: "fit-start-small fit-start-muted fit-start-additional-meta",
		});

		const body = details.createDiv({ cls: "fit-start-additional-body" });
		const disabled = isActive(this.activity);

		// 1. Crawl depth
		const depthSection = body.createDiv({ cls: "fit-start-additional-group" });
		const depthHead = depthSection.createDiv({ cls: "fit-start-row" });
		depthHead.createSpan({ text: "Crawl depth", cls: "fit-start-small fit-start-strong" });
		const depthValue = depthHead.createSpan({ text: String(settings.depth), cls: "fit-start-depth-badge" });
		const depthSlider = depthSection.createEl("input", {
			type: "range",
			cls: "fit-start-depth-slider",
			attr: { min: "0", max: String(MAX_CRAWL_DEPTH), step: "1", "aria-label": "Crawl depth" },
		});
		depthSlider.value = String(settings.depth);
		depthSlider.disabled = disabled;
		depthSlider.addEventListener("input", () => {
			const next = Number(depthSlider.value);
			depthValue.setText(String(next));
			void this.saveCrawlSettings({ depth: next });
		});
		depthSection.createDiv({
			text: "0 imports the start page only; 1 also imports direct links. Out-of-range links stay as gray nodes.",
			cls: "fit-start-small fit-start-muted",
		});

		// 2. Allowed page URLs whitelist
		const urlSection = body.createDiv({ cls: "fit-start-additional-group" });
		const urlHead = urlSection.createDiv({ cls: "fit-start-row" });
		urlHead.createSpan({ text: "Allowed page URLs", cls: "fit-start-small fit-start-strong" });
		const resetUrlsBtn = urlHead.createEl("button", {
			text: "Reset",
			cls: "fit-start-link is-small",
			attr: { type: "button" },
		});
		resetUrlsBtn.disabled = disabled;
		const urlHost = urlSection.createDiv({ cls: "fit-start-additional-tags" });
		const mountUrlTags = (values: string[]) => {
			urlHost.empty();
			tagInput(urlHost, {
				values,
				noun: "URL rule",
				normalize: normalizeUrlRule,
				onChange: async (next) => {
					await this.saveCrawlSettings({ allowUrls: next });
				},
			});
		};
		mountUrlTags(settings.allowUrls);
		resetUrlsBtn.addEventListener("click", () => {
			const defaults = [...DEFAULT_ALLOWED_URLS];
			void this.saveCrawlSettings({ allowUrls: defaults });
			mountUrlTags(defaults);
		});

		// 3. Allowed content types whitelist
		const typeSection = body.createDiv({ cls: "fit-start-additional-group" });
		const typeHead = typeSection.createDiv({ cls: "fit-start-row" });
		typeHead.createSpan({ text: "Allowed content types", cls: "fit-start-small fit-start-strong" });
		const resetTypesBtn = typeHead.createEl("button", {
			text: "Enable all",
			cls: "fit-start-link is-small",
			attr: { type: "button" },
		});
		resetTypesBtn.disabled = disabled;
		const typeList = typeSection.createDiv({ cls: "fit-start-type-toggles" });
		const activeTypes = new Set<FetchType>(settings.allowTypes);
		const checkboxes = new Map<FetchType, HTMLInputElement>();
		for (const type of FETCH_TYPES) {
			const meta = TYPE_META[type];
			const chip = typeList.createEl("label", {
				cls: `fit-start-type-toggle${activeTypes.has(type) ? " is-checked" : ""}`,
				attr: { title: meta.desc },
			});
			const cb = chip.createEl("input", { type: "checkbox" });
			cb.checked = activeTypes.has(type);
			cb.disabled = disabled;
			checkboxes.set(type, cb);
			chip.createSpan({ text: meta.label });
			cb.addEventListener("change", () => {
				if (cb.checked) activeTypes.add(type);
				else activeTypes.delete(type);
				chip.toggleClass("is-checked", cb.checked);
				void this.saveCrawlSettings({ allowTypes: FETCH_TYPES.filter((t) => activeTypes.has(t)) });
			});
		}
		resetTypesBtn.addEventListener("click", () => {
			for (const type of FETCH_TYPES) {
				activeTypes.add(type);
				const cb = checkboxes.get(type);
				if (cb) {
					cb.checked = true;
					cb.parentElement?.toggleClass("is-checked", true);
				}
			}
			void this.saveCrawlSettings({ allowTypes: [...DEFAULT_ALLOWED_TYPES] });
		});

		// 4. Clean names on fetch
		const cleanSection = body.createDiv({ cls: "fit-start-additional-group" });
		const cleanRow = cleanSection.createDiv({ cls: "fit-start-row" });
		cleanRow.createSpan({ text: "Clean names on fetch", cls: "fit-start-small fit-start-strong" });
		const cleanToggle = new ToggleComponent(cleanRow)
			.setValue(Boolean(settings.cleanNames))
			.setDisabled(disabled)
			.onChange((value) => {
				void this.saveCrawlSettings({ cleanNames: value });
			});
		cleanToggle.toggleEl.setAttr("aria-label", "Clean names on fetch");
		cleanSection.createDiv({
			text: "Tidy fetched file, page, and section names (decode URL escapes, replace underscores with spaces, remove Moodle boilerplate).",
			cls: "fit-start-small fit-start-muted",
		});
	}

	private renderLocal(parent: HTMLElement): void {
		const card = parent.createDiv({ cls: "fit-start-card fit-start-local" });
		const head = card.createDiv({ cls: "fit-start-card-head is-start" });
		setIcon(head.createSpan({ cls: "fit-start-card-icon" }), "folder");
		head.createEl("h3", { text: "From a folder in this vault", cls: "fit-start-card-title" });

		card.createDiv({
			text: "Track a folder with your own notes and files. It keeps its structure, and you need no Moodle login.",
			cls: "fit-start-muted",
		});

		const choose = card.createEl("button", { cls: "fit-start-icon-button" });
		setIcon(choose.createSpan({ cls: "fit-start-button-icon" }), "folder");
		choose.createSpan({ text: "Choose folder" });
		choose.disabled = isActive(this.activity);
		choose.addEventListener("click", () => this.chooseFolder());
	}

	/** Plan, activity and result cards; repainted on every progress event. */
	private renderLive(): void {
		const host = this.live;
		if (!host) return;
		host.empty();
		if (this.error && !this.activity) this.renderError(host, this.error);
		if (this.plan) this.renderPlan(host, this.plan);
		if (this.activity) this.renderActivity(host, this.activity);
		if (this.result && this.activity?.status === "done") this.renderResult(host, this.result);
	}

	private renderActivity(host: HTMLElement, activity: Activity): void {
		const card = host.createDiv({ cls: "fit-start-card fit-start-activity" });
		const head = card.createDiv({ cls: "fit-start-row" });
		const left = head.createDiv({ cls: "fit-start-activity-title" });
		left.createEl("h3", { text: "Import", cls: "fit-start-activity-heading" });
		left.createSpan({
			text: {
				"local-folder": "Local folder",
				"saved-import": "Saved page",
				"moodle-import": "Moodle",
				"links-import": "Links",
				nextcloud: "Nextcloud",
				crawl: "Crawl",
			}[activity.source],
			cls: "fit-start-pill",
		});
		if (isActive(activity)) {
			const cancel = head.createEl("button", { text: "Cancel import", cls: "fit-start-link" });
			cancel.disabled = activity.status === "cancelling";
			cancel.addEventListener("click", () => this.cancelRun());
		} else {
			head.createEl("button", { text: "Dismiss", cls: "fit-start-link" }).addEventListener("click", () => {
				this.activity = null;
				this.result = null;
				this.error = null;
				this.render();
			});
		}

		const status = card.createDiv({ cls: "fit-start-row", attr: { role: "status" } });
		const label = status.createDiv({ cls: "fit-start-status-text" });
		if (activity.subject) label.createSpan({ text: activity.subject, cls: "fit-start-strong" });
		label.createSpan({
			text: phaseText(activity),
			cls: activity.status === "failed" ? "fit-start-attention" : "fit-start-muted",
		});
		status.createSpan({ text: countLabel(activity), cls: "fit-start-small fit-start-muted" });

		const fraction = progressFraction(activity);
		const bar = card.createDiv({
			cls: `fit-start-bar${fraction === null && isActive(activity) ? " is-indeterminate" : ""}`,
			attr: { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": "Import progress" },
		});
		if (fraction !== null) bar.setAttr("aria-valuenow", String(Math.round(fraction * 100)));
		bar.createDiv({ cls: "fit-start-bar-fill" }).style.setProperty("--fit-fill", `${(fraction ?? 0) * 100}%`);

		const rows = visibleRows(activity);
		if (rows.length > 0) {
			const list = card.createDiv({ cls: "fit-start-rows" });
			for (const row of rows) this.renderRow(list, row);
		}

		if (activity.status === "failed" && activity.error) {
			const box = card.createDiv({ cls: "fit-start-error", attr: { role: "alert" } });
			setIcon(box.createSpan({ cls: "fit-start-error-icon" }), "circle-alert");
			box.createDiv({ text: activity.error, cls: "fit-start-small" });
		}

		const summary = activity.summary ?? (activity.failedFiles > 0 ? `${activity.failedFiles} files failed` : null);
		if (summary || activity.rows.length > rows.length) {
			card.createDiv({ cls: "fit-start-divider" });
			const foot = card.createDiv({ cls: "fit-start-row" });
			foot.createSpan({ text: summary ?? "", cls: "fit-start-small fit-start-muted" });
			if (activity.rows.length > 0) {
				foot.createEl("button", { text: "View details", cls: "fit-start-link is-small" }).addEventListener("click", () => {
					new DetailsModal(this.app, activity).open();
				});
			}
		}
	}

	private renderRow(list: HTMLElement, row: OutcomeRow): void {
		const el = list.createDiv({ cls: `fit-start-file is-${row.state}`, attr: row.message ? { title: row.message } : {} });
		setIcon(
			el.createSpan({ cls: "fit-start-file-icon" }),
			row.state === "failed" ? "circle-alert" : row.state === "muted" ? "minus" : "check",
		);
		el.createSpan({ text: row.label, cls: "fit-start-file-name" });
		el.createSpan({ text: row.outcome, cls: "fit-start-small fit-start-file-outcome" });
	}

	private renderPlan(host: HTMLElement, plan: PlanState): void {
		const card = host.createDiv({ cls: "fit-start-card fit-start-plan" });
		const head = card.createDiv({ cls: "fit-start-row" });
		head.createEl("h3", { text: plan.model.heading, cls: "fit-start-activity-heading" });
		head.createSpan({ text: semesterLabel(plan.semester), cls: "fit-start-pill" });

		const lines = card.createEl("ul", { cls: "fit-start-plan-lines" });
		for (const line of plan.model.lines) lines.createEl("li", { text: line });
		if (plan.model.nothingToAdd) {
			card.createDiv({ text: "Nothing new to add. This folder is already indexed.", cls: "fit-start-muted" });
		}
		if (plan.model.placementWarning) {
			const box = card.createDiv({ cls: "fit-start-error", attr: { role: "alert" } });
			setIcon(box.createSpan({ cls: "fit-start-error-icon" }), "circle-alert");
			box.createDiv({ text: plan.model.placementWarning, cls: "fit-start-small" });
		}

		if (plan.model.needs.length > 0) {
			card.createDiv({
				text: "This folder has no subject code or title yet. Enter them to add it.",
				cls: "fit-start-muted",
			});
			const form = card.createDiv({ cls: "fit-start-fields" });
			if (plan.model.needs.includes("code")) {
				this.renderField(form, "Subject code", "IAL", plan.code, plan.errors.code, (value) => {
					plan.code = value;
				});
			}
			if (plan.model.needs.includes("title")) {
				this.renderField(form, "Subject title", "Algorithms", plan.title, plan.errors.title, (value) => {
					plan.title = value;
				});
			}
		}

		if (this.error) this.renderError(card, this.error);

		const actions = card.createDiv({ cls: "fit-start-actions" });
		const apply = actions.createEl("button", { text: "Add to workspace", cls: "mod-cta" });
		apply.disabled = !plan.model.canApply || plan.model.nothingToAdd;
		apply.addEventListener("click", () => void this.applyPlan());
		if (this.error?.code === "conflict") {
			actions.createEl("button", { text: "Plan again" }).addEventListener("click", () => {
				void this.startPlan(plan.vaultRelative);
			});
		}
		actions.createEl("button", { text: "Cancel" }).addEventListener("click", () => {
			this.plan = null;
			this.error = null;
			this.render();
		});
	}

	private renderField(
		form: HTMLElement,
		label: string,
		placeholder: string,
		value: string,
		error: string | undefined,
		onInput: (value: string) => void,
	): void {
		const field = form.createEl("label", { cls: "fit-start-field" });
		field.createSpan({ text: label, cls: "fit-start-small fit-start-strong" });
		const input = field.createEl("input", { type: "text", attr: { placeholder, "aria-label": label } });
		input.value = value;
		input.toggleClass("is-invalid", Boolean(error));
		input.addEventListener("input", () => onInput(input.value));
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") void this.applyPlan();
		});
		if (error) field.createSpan({ text: error, cls: "fit-start-small fit-start-attention" });
	}

	/** Import completed state (screen 04). */
	private renderResult(host: HTMLElement, state: ResultState): void {
		const { outcome } = state;
		const card = host.createDiv({ cls: "fit-start-card fit-start-result" });
		const head = card.createDiv({ cls: "fit-start-row" });
		head.createEl("h3", { text: outcome.headline, cls: "fit-start-result-title" });
		if (outcome.attention) head.createSpan({ text: outcome.attention, cls: "fit-start-small fit-start-attention" });
		card.createDiv({ text: outcome.body, cls: "fit-start-body-text fit-start-muted" });

		if (outcome.failures.length > 0) {
			const list = card.createDiv({ cls: "fit-start-failures" });
			for (const failure of outcome.failures.slice(0, 3)) {
				const row = list.createDiv({ cls: "fit-start-row" });
				row.createSpan({ text: failure.name });
				row.createSpan({ text: failure.reason, cls: "fit-start-small fit-start-attention" });
			}
			if (outcome.failures.length > 3) {
				list.createDiv({ text: `and ${outcome.failures.length - 3} more`, cls: "fit-start-small fit-start-muted" });
			}
		}

		const actions = card.createDiv({ cls: "fit-start-actions is-split" });
		if (this.deps.openCourse) {
			actions.createEl("button", { text: "Open on the study map", cls: "mod-cta" }).addEventListener("click", () => {
				this.deps.openCourse?.(state.subject);
			});
		}
		if (outcome.failures.length > 0) {
			actions.createEl("button", { text: "Review failures" }).addEventListener("click", () => {
				new FailuresModal(this.app, outcome.failures, (url) => this.openUrl(url)).open();
			});
		}
		this.renderMore(card, state.subject);
	}

	private moreFor(subject: ImportedSubject): MoreState {
		if (!this.more || this.more.manifest !== subject.manifest) {
			this.more = { manifest: subject.manifest, open: false, loading: false, notes: null, error: null, filter: "", selected: new Set() };
		}
		return this.more;
	}

	private renderMore(card: HTMLElement, subject: ImportedSubject): void {
		const more = this.moreFor(subject);
		const details = card.createEl("details", { cls: "fit-start-more" });
		details.open = more.open;
		const summary = details.createEl("summary", { cls: "fit-start-more-summary" });
		summary.createSpan({ text: "More", cls: "fit-start-strong" });
		summary.createSpan({
			text: more.notes ? `${linkCount(more.notes)} unresolved links` : "Import linked pages and files",
			cls: "fit-start-small fit-start-muted",
		});
		details.addEventListener("toggle", () => {
			// Creating an open <details> also fires "toggle"; only a user change re-renders.
			if (details.open === more.open) return;
			more.open = details.open;
			if (more.open && !more.notes && !more.loading) void this.loadLinks(subject);
			else this.renderLive();
		});
		if (!more.open) return;

		const body = details.createDiv({ cls: "fit-start-more-body" });
		if (more.loading) {
			body.createDiv({ text: "Looking for links\u2026", cls: "fit-start-small fit-start-muted" });
			return;
		}
		if (more.error) body.createDiv({ text: more.error, cls: "fit-start-small fit-start-attention", attr: { role: "alert" } });
		if (!more.notes) return;
		if (more.notes.length === 0) {
			body.createDiv({ text: "Every link in the imported notes is already stored locally.", cls: "fit-start-small fit-start-muted" });
			return;
		}

		const filter = body.createEl("input", {
			type: "search",
			cls: "fit-start-more-filter",
			attr: { placeholder: "Filter links", "aria-label": "Filter links" },
		});
		filter.value = more.filter;
		const list = body.createDiv({ cls: "fit-start-more-list" });
		const actions = body.createDiv({ cls: "fit-start-actions is-split" });
		const count = actions.createSpan({ cls: "fit-start-small fit-start-muted" });
		const button = actions.createEl("button", { cls: "mod-cta" });
		const sync = (): void => {
			button.setText(importMoreLabel(more.selected.size));
			button.disabled = more.selected.size === 0 || isActive(this.activity);
			count.setText(more.selected.size === 0 ? "Select links to import" : `${more.selected.size} selected`);
		};
		const notes = more.notes;
		const paint = (): void => this.renderMoreList(list, notes, more, sync);
		// The list repaints in place so typing keeps focus in the filter box.
		filter.addEventListener("input", () => {
			more.filter = filter.value;
			paint();
		});
		button.addEventListener("click", () => void this.importMore(subject));
		paint();
		sync();
	}

	private renderMoreList(list: HTMLElement, notes: NoteLinks[], more: MoreState, sync: () => void): void {
		list.empty();
		const groups = filterLinks(notes, more.filter);
		if (groups.length === 0) {
			list.createDiv({ text: "No links match the filter.", cls: "fit-start-small fit-start-muted" });
			return;
		}
		for (const note of groups) {
			const group = list.createDiv({ cls: "fit-start-more-group" });
			const head = group.createDiv({ cls: "fit-start-row" });
			const title = head.createDiv({ cls: "fit-start-more-note" });
			title.createSpan({ text: note.title, cls: "fit-start-strong" });
			title.createSpan({ text: note.path, cls: "fit-start-small fit-start-muted" });
			const all = note.links.every((l) => more.selected.has(l.url));
			head.createEl("button", { text: all ? "Clear" : "Select all", cls: "fit-start-link is-small" }).addEventListener("click", () => {
				for (const link of note.links) {
					if (all) more.selected.delete(link.url);
					else more.selected.add(link.url);
				}
				this.renderMoreList(list, notes, more, sync);
				sync();
			});
			for (const link of note.links) {
				const row = group.createEl("label", { cls: "fit-start-more-link", attr: { title: link.diagnostic ?? link.url } });
				const box = row.createEl("input", { type: "checkbox" });
				box.checked = more.selected.has(link.url);
				box.disabled = isActive(this.activity);
				box.addEventListener("change", () => {
					if (box.checked) more.selected.add(link.url);
					else more.selected.delete(link.url);
					sync();
				});
				const text = row.createDiv({ cls: "fit-start-more-text" });
				text.createSpan({ text: link.label, cls: "fit-start-more-label" });
				text.createSpan({ text: link.url, cls: "fit-start-small fit-start-muted fit-start-more-url" });
				const tags = row.createDiv({ cls: "fit-start-more-tags" });
				tags.createSpan({ text: link.kind === "page" ? "Page" : "File", cls: "fit-start-pill" });
				if (link.origin === "moodle") tags.createSpan({ text: "Moodle", cls: "fit-start-pill" });
				if (link.status) tags.createSpan({ text: "Failed before", cls: "fit-start-small fit-start-attention" });
			}
		}
	}

	private async loadLinks(subject: ImportedSubject): Promise<void> {
		const more = this.moreFor(subject);
		more.loading = true;
		more.error = null;
		this.renderLive();
		try {
			const result = await this.deps.backend().links(subject.semester, subject.code);
			more.notes = result.notes;
			const present = new Set(result.notes.flatMap((n) => n.links.map((l) => l.url)));
			for (const url of [...more.selected]) if (!present.has(url)) more.selected.delete(url);
		} catch (error) {
			more.error = describeError(error).message;
		} finally {
			more.loading = false;
			if (this.more === more) this.renderLive();
		}
	}

	/** Fetch the picked links; they are recorded as additional sources of the subject. */
	private async importMore(subject: ImportedSubject): Promise<void> {
		const more = this.moreFor(subject);
		if (isActive(this.activity) || more.selected.size === 0) return;
		const urls = [...more.selected];
		const needsSession = linksNeedSession(more.notes ?? [], more.selected);
		this.error = null;
		this.activity = startActivity("links-import", subject.code);
		this.render();
		let failure: unknown = null;
		try {
			const session = withSiteCookies(needsSession ? await this.deps.moodle.payload() : null, await this.siteCookies());
			const run = this.begin(
				this.deps.backend().importLinks(session, subject.semester, subject.code, urls, (e) => this.onEvent(e)),
			);
			await run.done;
		} catch (error) {
			failure = error;
		}
		this.run = null;
		// Links a third-party sign-in blocked leave the run partial; they are retried after the sign-in below.
		const otherFailures = this.otherFailures;
		const blocked = failure instanceof BackendError && failure.code === "partial" && signInRequests(this.blocked).length > 0;
		if (failure !== null && !blocked) {
			if (failure instanceof BackendError && failure.code === "auth_expired") this.deps.moodle.expired();
			this.failActivity(failure);
			return;
		}
		if (!(await this.retrySignIns(subject.semester, subject.code, subject.code))) return;
		if (failure !== null && otherFailures > 0) {
			this.failActivity(failure);
			return;
		}
		const snapshot = await this.deps.backend().listItems(subject.semester, subject.code).catch(() => null);
		this.result = { outcome: importOutcome(snapshot), subject };
		this.activity = finishActivity(this.activity ?? startActivity("links-import"), "done");
		more.selected.clear();
		more.notes = null;
		await this.notifyImported(subject);
		await this.loadLinks(subject);
		this.render();
	}

	private renderError(parent: HTMLElement, error: ErrorModel): void {
		const box = parent.createDiv({ cls: `fit-start-error is-${error.code}`, attr: { role: "alert" } });
		setIcon(box.createSpan({ cls: "fit-start-error-icon" }), "circle-alert");
		const text = box.createDiv({ cls: "fit-start-error-text" });
		text.createDiv({ text: error.title, cls: "fit-start-strong" });
		text.createDiv({ text: error.message, cls: "fit-start-small" });
	}

	private openUrl(url: string): void {
		if (this.deps.openUrl) void this.deps.openUrl(url);
		else void openInObsidianBrowser(this.app, url);
	}
}

/** Fuzzy picker over the vault's folders. */
class FolderModal extends FuzzySuggestModal<string> {
	private readonly choices: string[];
	private readonly onChoose: (path: string) => void;

	constructor(app: App, choices: string[], onChoose: (path: string) => void) {
		super(app);
		this.choices = choices;
		this.onChoose = onChoose;
		this.setPlaceholder("Choose a subject folder in this vault");
		this.emptyStateText = "No folders in this vault.";
	}

	getItems(): string[] {
		return this.choices;
	}

	getItemText(item: string): string {
		return item;
	}

	onChooseItem(item: string): void {
		this.onChoose(item);
	}
}

/** Full outcome log behind "View details". */
class DetailsModal extends Modal {
	private readonly activity: Activity;

	constructor(app: App, activity: Activity) {
		super(app);
		this.activity = activity;
	}

	onOpen(): void {
		this.modalEl.addClass("fit-start-modal");
		this.titleEl.setText(this.activity.subject ? `Import details \u00b7 ${this.activity.subject}` : "Import details");
		const list = this.contentEl.createDiv({ cls: "fit-start-rows" });
		for (const row of this.activity.rows) {
			const el = list.createDiv({ cls: `fit-start-file is-${row.state}`, attr: row.message ? { title: row.message } : {} });
			setIcon(
				el.createSpan({ cls: "fit-start-file-icon" }),
				row.state === "failed" ? "circle-alert" : row.state === "muted" ? "minus" : "check",
			);
			el.createSpan({ text: row.label, cls: "fit-start-file-name" });
			el.createSpan({ text: row.outcome, cls: "fit-start-small fit-start-file-outcome" });
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** Failed attachments with their Moodle source links. */
class FailuresModal extends Modal {
	private readonly failures: FailureRow[];
	private readonly openUrl: (url: string) => void;

	constructor(app: App, failures: FailureRow[], openUrl: (url: string) => void) {
		super(app);
		this.failures = failures;
		this.openUrl = openUrl;
	}

	onOpen(): void {
		this.modalEl.addClass("fit-start-modal");
		this.titleEl.setText("Files that need attention");
		const list = this.contentEl.createDiv({ cls: "fit-start-rows" });
		for (const failure of this.failures) {
			const el = list.createDiv({ cls: "fit-start-file is-failed" });
			setIcon(el.createSpan({ cls: "fit-start-file-icon" }), "circle-alert");
			const name = el.createDiv({ cls: "fit-start-file-name" });
			name.createDiv({ text: failure.name });
			name.createDiv({ text: failure.itemTitle, cls: "fit-start-small fit-start-muted" });
			el.createSpan({ text: failure.reason, cls: "fit-start-small fit-start-attention" });
			const url = failure.sourceUrl;
			if (url) {
				el.createEl("button", { text: "View in Moodle \u2197", cls: "fit-start-link is-small" }).addEventListener(
					"click",
					() => this.openUrl(url),
				);
			}
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** Asks for the saved Moodle page and the subject folder to create. */
class SavedImportModal extends Modal {
	private readonly onSubmit: (html: string, folderName: string) => void;

	constructor(app: App, onSubmit: (html: string, folderName: string) => void) {
		super(app);
		this.onSubmit = onSubmit;
	}

	onOpen(): void {
		this.titleEl.setText("Import a saved Moodle page");
		const form = this.contentEl.createDiv({ cls: "fit-start-fields" });
		const html = this.field(form, "Saved course page (.html), full path", "/home/me/Downloads/course.html");
		const folder = this.field(form, "New subject folder name", "IAL-Algoritmy");
		const submit = () => {
			if (html.value.trim() === "" || folder.value.trim() === "") return;
			this.close();
			this.onSubmit(html.value.trim(), folder.value.trim());
		};
		folder.addEventListener("keydown", (event) => {
			if (event.key === "Enter") submit();
		});
		const actions = this.contentEl.createDiv({ cls: "fit-start-actions" });
		actions.createEl("button", { text: "Import", cls: "mod-cta" }).addEventListener("click", submit);
		actions.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
	}

	private field(form: HTMLElement, label: string, placeholder: string): HTMLInputElement {
		const field = form.createEl("label", { cls: "fit-start-field" });
		field.createSpan({ text: label, cls: "fit-start-small fit-start-strong" });
		return field.createEl("input", { type: "text", attr: { placeholder, "aria-label": label } });
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** Register the start view and its commands; returns the handle used to reveal it. */
export function register(plugin: Plugin, deps: StartDeps): StartHandle {
	plugin.registerView(VIEW_TYPE, (leaf) => new StartView(leaf, deps));

	const reveal = async (): Promise<StartView | null> => {
		const { workspace } = plugin.app;
		let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getLeaf("tab");
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		await workspace.revealLeaf(leaf);
		return leaf.view instanceof StartView ? leaf.view : null;
	};

	plugin.addCommand({
		id: "open-start",
		name: "Open home",
		callback: () => {
			void reveal();
		},
	});

	plugin.addCommand({
		id: "import-saved-page",
		name: "Import saved Moodle page",
		callback: () => {
			new SavedImportModal(plugin.app, (html, folderName) => {
				void reveal().then((view) => view?.startSavedImport(html, folderName));
			}).open();
		},
	});

	return { reveal };
}
