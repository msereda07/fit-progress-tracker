// Start view (screens 00 and 04): Moodle panel (not-connected state only), local folder
// adoption, import activity and the import result. Pure logic lives in start-model.ts.

import { DropdownComponent, FuzzySuggestModal, ItemView, Modal, Notice, TFolder, ToggleComponent, setIcon, setTooltip } from "obsidian";
import type { App, Plugin, WorkspaceLeaf } from "obsidian";
import { BackendError } from "../backend";
import type { Backend, EventRun } from "../backend";
import type { AdoptResult, CourseCheckResult, ImportEvent, MoodleCourse, MoodleTerm, NoteLinks } from "../contract";
import { filterLinks, importMoreLabel, linkCount, linksNeedSession } from "./start-model";
import { changedCourseUrls, courseRows, isTermOpen, toggleTerm, type OpenTerms } from "./course-model";
import type { MoodleConnection } from "../session";
import { MOODLE_ORIGIN, signInRequests, withSiteCookies } from "../session-model";
import type { ElectronCookie, SessionPayload, SignInRequest } from "../session-model";
import {
	activitySubject,
	adoptRows,
	adoptSummary,
	checkCodeTitle,
	countLabel,
	describeError,
	finishActivity,
	folderArg,
	importOutcome,
	isActive,
	isSemester,
	localSubjectsLabel,
	manifestCode,
	markCancelling,
	phaseText,
	pickSemester,
	planModel,
	progressFraction,
	reduceEvent,
	savedImportDestination,
	semesterLabel,
	semesterOptions,
	startActivity,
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

export interface StartDeps {
	backend(): Backend;
	readonly moodle: MoodleConnection;
	rememberDevice(): boolean;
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
	/** "Browse subjects" link. */
	browseSubjects?(): void;
	/** "Open course" button of the import result. */
	openCourse?(subject: ImportedSubject): void;
	/** Open a Moodle source link. Default: window.open. */
	openUrl?(url: string): void;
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
	private subjectCount: number | null = null;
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
	private courses: MoodleTerm[] | null = null;
	private coursesError: string | null = null;
	private loadingCourses = false;
	private lastUpdates = new Map<string, string | null | undefined>();
	private checks = new Map<string, CourseCheckResult>();
	private checkChanges = false;
	private checking = false;
	private selected = new Set<string>();
	/** Expanded Moodle terms; null = default (first open). Reset when the course list is dropped for a new semester/login. */
	private openTerms: OpenTerms = null;

	constructor(leaf: WorkspaceLeaf, deps: StartDeps) {
		super(leaf);
		this.deps = deps;
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return "FIT Tracker";
	}

	getIcon(): string {
		return "house";
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("fit-tracker", "fit-start");
		this.remember = this.deps.rememberDevice();
		this.register(
			this.deps.moodle.subscribe(() => {
				if (this.deps.moodle.state === "connected" && this.courses === null) void this.loadCourses();
				this.render();
			}),
		);
		this.render();
		await this.refresh();
	}

	async onClose(): Promise<void> {
		if (this.frame) window.cancelAnimationFrame(this.frame);
		this.run?.cancel();
		this.contentEl.empty();
	}

	/** Re-read semesters and the local subject count. */
	async refresh(): Promise<void> {
		try {
			const backend = this.deps.backend();
			this.semesters = semesterOptions(await backend.listSemesters(), this.deps.semester());
			if (!this.semester || !this.semesters.includes(this.semester)) {
				this.semester = pickSemester(this.semesters, this.deps.semester());
			}
			await this.refreshCount();
		} catch (error) {
			this.error = describeError(error);
		}
		this.render();
		if (this.deps.moodle.state === "connected" && this.courses === null) await this.loadCourses();
	}

	/** Enrolled courses for the selected semester, plus local update times for the ones already imported. */
	private async loadCourses(): Promise<void> {
		if (this.loadingCourses || !isSemester(this.semester)) return;
		const semester = this.semester;
		this.loadingCourses = true;
		this.coursesError = null;
		this.render();
		try {
			const backend = this.deps.backend();
			const session = await this.deps.moodle.payload();
			const result = await backend.moodleCourses(session, semester);
			const subjects = await backend.listSubjects(semester);
			if (semester === this.semester) {
				this.courses = result.terms;
				this.lastUpdates = new Map(subjects.map((s) => [s.code, s.last_local_update]));
			}
		} catch (error) {
			this.sessionError(error);
		} finally {
			this.loadingCourses = false;
		}
		this.render();
		if (this.checkChanges) await this.runChecks();
	}

	private sessionError(error: unknown): void {
		if (error instanceof BackendError && error.code === "auth_expired") this.deps.moodle.expired();
		else this.coursesError = describeError(error).message;
	}

	private allCourses(): MoodleCourse[] {
		return (this.courses ?? []).flatMap((term) => term.courses);
	}

	/** Optional remote check: pages only, no downloads; only courses that already exist locally. */
	private async runChecks(): Promise<void> {
		if (this.checking || this.courses === null) return;
		this.checking = true;
		this.render();
		try {
			const session = await this.deps.moodle.payload();
			for (const course of this.allCourses()) {
				if (!this.checkChanges) break;
				if (course.manifest === null) continue;
				const check = await this.deps.backend().checkMoodle(session, course.url, course.destination, course.code);
				this.checks.set(course.url, check);
				this.render();
			}
		} catch (error) {
			this.sessionError(error);
		} finally {
			this.checking = false;
		}
		this.render();
	}

	/** Import the selected courses one after another; a partial import still publishes and is reviewed. */
	private async importSelected(): Promise<void> {
		if (isActive(this.activity)) return;
		const semester = this.semester;
		const chosen = this.allCourses().filter(
			(c): c is MoodleCourse & { code: string; destination: string } =>
				this.selected.has(c.url) && c.code !== null && c.destination !== null,
		);
		this.error = null;
		this.plan = null;
		this.result = null;
		for (const course of chosen) {
			this.activity = startActivity("moodle-import", activitySubject(course.code, course.title));
			this.render();
			try {
				const moodle = await this.deps.moodle.payload();
				const session = withSiteCookies(moodle, await this.siteCookies()) ?? moodle;
				const run = this.begin(
					this.deps.backend().importLive(session, course.url, course.destination, course.code, (e) => this.onEvent(e)),
				);
				await run.done;
			} catch (error) {
				if (!(error instanceof BackendError && error.code === "partial")) {
					if (error instanceof BackendError && error.code === "auth_expired") this.deps.moodle.expired();
					this.failActivity(error);
					this.run = null;
					break;
				}
			}
			this.run = null;
			if (!(await this.retrySignIns(semester, course.code, course.code))) break;
			const snapshot = await this.deps
				.backend()
				.listItems(semester, course.code)
				.catch(() => null);
			const subject: ImportedSubject = {
				semester,
				code: course.code,
				manifest: snapshot?.subject.manifest ?? `${course.destination}/${course.code}.toml`,
				source: "import",
			};
			this.result = { outcome: importOutcome(snapshot), subject };
			const base = this.activity ?? startActivity("moodle-import");
			this.activity = finishActivity(base, "done");
			this.selected.delete(course.url);
			this.checks.delete(course.url);
			await this.notifyImported(subject);
		}
		await this.refreshCount();
		this.courses = null;
		await this.loadCourses();
	}

	private async refreshCount(): Promise<void> {
		this.subjectCount = null;
		if (!isSemester(this.semester)) return;
		try {
			this.subjectCount = (await this.deps.backend().listSubjects(this.semester)).length;
		} catch (error) {
			this.error = describeError(error);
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
			await this.refreshCount();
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
			await this.refreshCount();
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
		this.courses = null;
		this.openTerms = null;
		this.checks.clear();
		this.selected.clear();
		if (this.deps.moodle.state === "connected") void this.loadCourses();
		this.error = null;
		this.plan = null;
		this.result = null;
		await this.deps.setSemester?.(value);
		await this.refreshCount();
		this.render();
	}

	// ---- rendering ----

	private render(): void {
		const root = this.contentEl;
		root.empty();
		const body = root.createDiv({ cls: "fit-start-body" });

		const heading = body.createDiv({ cls: "fit-start-heading" });
		const titles = heading.createDiv({ cls: "fit-start-titles" });
		titles.createEl("h1", { text: "Study workspace", cls: "fit-start-title" });
		titles.createDiv({
			text: "Connect Moodle or add the material already on your device.",
			cls: "fit-start-subtitle",
		});
		this.renderSemester(heading);

		const sources = body.createDiv({ cls: "fit-start-sources" });
		this.renderMoodle(sources);
		this.renderLocal(sources);

		this.live = body.createDiv({ cls: "fit-start-live" });
		this.renderLive();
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

	private renderMoodle(parent: HTMLElement): void {
		const moodle = this.deps.moodle;
		const card = parent.createDiv({ cls: "fit-start-card fit-start-moodle" });
		if (moodle.state === "connected") {
			this.renderCourses(card);
			return;
		}
		const head = card.createDiv({ cls: "fit-start-card-head" });
		head.createEl("h3", { text: "Moodle", cls: "fit-start-card-title" });
		head.createSpan({ text: moodle.message, cls: "fit-start-small fit-start-muted" });

		const intro = card.createDiv({ cls: "fit-start-intro" });
		intro.createEl("h2", { text: "Your enrolled courses, in one place", cls: "fit-start-hero" });
		intro.createDiv({
			text: "Sign in through VUT in an Obsidian web tab. Then choose courses to import their pages and files.",
			cls: "fit-start-body-text fit-start-muted",
		});

		const remember = card.createDiv({ cls: "fit-start-remember" });
		const toggle = new ToggleComponent(remember).setValue(this.remember).onChange((value) => {
			this.remember = value;
		});
		toggle.toggleEl.setAttr("aria-label", "Remember this device");
		remember.createSpan({ text: "Remember this device" });

		const actions = card.createDiv({ cls: "fit-start-actions" });
		const login = actions.createEl("button", {
			text: moodle.state === "expired" ? "Reconnect" : "Log in to Moodle",
			cls: "mod-cta",
		});
		login.disabled = moodle.state === "connecting" || isActive(this.activity);
		login.addEventListener("click", () => void moodle.connect(this.remember));
		if (moodle.state === "expired") {
			actions.createEl("button", { text: "Disconnect" }).addEventListener("click", () => void moodle.disconnect());
		}
		actions.createSpan({ text: "Reuse until the session expires.", cls: "fit-start-small fit-start-muted" });
	}

	/** Screen 03: course table with the optional unfetched-change check. */
	private renderCourses(card: HTMLElement): void {
		const moodle = this.deps.moodle;
		const head = card.createDiv({ cls: "fit-start-card-head" });
		head.createEl("h3", { text: "Moodle courses", cls: "fit-start-card-title" });
		const status = head.createDiv({ cls: "fit-start-connection" });
		status.createSpan({ cls: "fit-start-dot" });
		status.createSpan({ text: this.remember ? "Connected \u00b7 Remembered" : "Connected", cls: "fit-start-small fit-start-done" });
		status
			.createEl("button", { text: "Disconnect", cls: "fit-start-link fit-start-small" })
			.addEventListener("click", () => {
				this.courses = null;
				this.openTerms = null;
				this.checks.clear();
				this.selected.clear();
				void moodle.disconnect();
			});

		const check = card.createDiv({ cls: "fit-start-row fit-start-check" });
		const checkText = check.createDiv();
		checkText.createDiv({ text: "Check for unfetched changes", cls: "fit-start-strong" });
		checkText.createDiv({
			text: this.checking ? "Checking\u2026 \u00b7 Does not download files" : "Optional \u00b7 Does not download files",
			cls: "fit-start-small fit-start-muted",
		});
		const toggle = new ToggleComponent(check).setValue(this.checkChanges).onChange((value) => {
			this.checkChanges = value;
			if (value) void this.runChecks();
			else this.render();
		});
		toggle.toggleEl.setAttr("aria-label", "Check for unfetched changes");

		if (this.coursesError) card.createDiv({ text: this.coursesError, cls: "fit-start-small fit-start-attention" });
		if (this.courses === null) {
			card.createDiv({
				text: this.loadingCourses ? "Loading enrolled courses\u2026" : "Choose a semester to list courses.",
				cls: "fit-start-muted",
			});
			return;
		}

		const labels = card.createDiv({ cls: "fit-start-course-row is-header" });
		const changed = changedCourseUrls(this.allCourses(), this.checks);
		const all = labels.createEl("input", { type: "checkbox", attr: { "aria-label": "Select all with changes" } });
		all.disabled = !this.checkChanges || changed.length === 0;
		all.checked = changed.length > 0 && changed.every((url) => this.selected.has(url));
		all.addEventListener("change", () => {
			for (const url of changed) {
				if (all.checked) this.selected.add(url);
				else this.selected.delete(url);
			}
			this.render();
		});
		labels.createSpan({ text: "Select all with changes", cls: "fit-start-course-main fit-start-link-text" });
		labels.createSpan({ text: "Local update", cls: "fit-start-course-col" });
		labels.createSpan({ text: "Unfetched changes", cls: "fit-start-course-col is-wide" });

		const groups = courseRows(this.courses, this.lastUpdates, this.checks, this.checkChanges, this.selected, new Date());
		const titles = groups.map((g) => g.title);
		for (const [index, group] of groups.entries()) {
			if (groups.length > 1) {
				const open = isTermOpen(this.openTerms, group.title, index);
				const header = card.createEl("button", {
					cls: `fit-start-term fit-start-small fit-start-muted${open ? " is-open" : ""}`,
					attr: { "aria-expanded": String(open) },
				});
				setIcon(header.createSpan({ cls: "fit-start-term-chevron" }), open ? "chevron-down" : "chevron-right");
				header.createSpan({ text: group.title, cls: "fit-start-term-title" });
				header.createSpan({
					text: `${group.selectedCount}/${group.selectableCount} selected`,
					cls: `fit-start-term-count${group.selectedCount > 0 ? " has-selection" : ""}`,
				});
				header.addEventListener("click", () => {
					this.openTerms = toggleTerm(this.openTerms, titles, group.title);
					this.render();
				});
				if (!open) continue;
			}
			if (group.rows.length === 0) card.createDiv({ text: "No enrolled courses", cls: "fit-start-muted" });
			for (const row of group.rows) {
				const el = card.createEl("label", { cls: `fit-start-course-row${row.selected ? " is-selected" : ""}` });
				const box = el.createEl("input", { type: "checkbox", attr: { "aria-label": row.label } });
				box.checked = row.selected;
				box.disabled = !row.selectable || isActive(this.activity);
				box.addEventListener("change", () => {
					if (box.checked) this.selected.add(row.course.url);
					else this.selected.delete(row.course.url);
					this.render();
				});
				const main = el.createDiv({ cls: "fit-start-course-main" });
				main.createDiv({ text: row.label, cls: "fit-start-course-title" });
				main.createDiv({ text: row.codeLabel, cls: "fit-start-small fit-start-muted" });
				el.createSpan({ text: row.localUpdate, cls: "fit-start-course-col fit-start-small fit-start-muted" });
				el.createSpan({
					text: row.change,
					cls: `fit-start-course-col is-wide fit-start-small ${row.changed ? "fit-start-attention" : "fit-start-muted"}`,
				});
			}
		}

		card.createDiv({ cls: "fit-start-divider" });
		const footer = card.createDiv({ cls: "fit-start-row" });
		const count = this.allCourses().filter((c) => this.selected.has(c.url)).length;
		footer.createSpan({
			text: `${count} course${count === 1 ? "" : "s"} selected \u00b7 ${semesterLabel(this.semester)}`,
			cls: "fit-start-small fit-start-muted",
		});
		const importButton = footer.createEl("button", { text: "Import", cls: "mod-cta" });
		importButton.disabled = count === 0 || isActive(this.activity);
		importButton.addEventListener("click", () => void this.importSelected());
	}

	private renderLocal(parent: HTMLElement): void {
		const card = parent.createDiv({ cls: "fit-start-card fit-start-local" });
		const head = card.createDiv({ cls: "fit-start-card-head is-start" });
		setIcon(head.createSpan({ cls: "fit-start-card-icon" }), "folder");
		head.createEl("h3", { text: "Local folder", cls: "fit-start-card-title" });

		card.createDiv({
			text: "Add an existing subject folder with your notes, files and progress.",
			cls: "fit-start-body-text fit-start-muted",
		});

		const choose = card.createEl("button", { cls: "fit-start-outline-button" });
		setIcon(choose.createSpan({ cls: "fit-start-button-icon" }), "folder");
		choose.createSpan({ text: "Choose local folder" });
		choose.disabled = isActive(this.activity);
		choose.addEventListener("click", () => this.chooseFolder());

		card.createDiv({ text: "Use its current structure. No Moodle login needed.", cls: "fit-start-small fit-start-muted" });
		card.createDiv({ cls: "fit-start-divider" });

		const footer = card.createDiv({ cls: "fit-start-row" });
		footer.createSpan({
			text: this.subjectCount === null ? "Local subjects" : localSubjectsLabel(this.subjectCount),
			cls: "fit-start-strong",
		});
		footer.createEl("button", { text: "Browse subjects", cls: "fit-start-link" }).addEventListener("click", () => {
			this.deps.browseSubjects?.();
		});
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
		left.createEl("h3", { text: "Import activity", cls: "fit-start-activity-heading" });
		left.createSpan({
			text: {
				"local-folder": "Local folder",
				"saved-import": "Saved page",
				"moodle-import": "Moodle",
				"links-import": "Links",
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
			actions.createEl("button", { text: "Open course", cls: "mod-cta" }).addEventListener("click", () => {
				this.deps.openCourse?.(state.subject);
			});
		}
		if (outcome.failures.length > 0) {
			actions.createEl("button", { text: "Review failures" }).addEventListener("click", () => {
				new FailuresModal(this.app, outcome.failures, (url) => this.openUrl(url)).open();
			});
		}
		card.createDiv({
			text: "Last local update changes only after successful publication.",
			cls: "fit-start-small fit-start-muted",
		});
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
		if (this.deps.openUrl) this.deps.openUrl(url);
		else window.open(url);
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
		name: "Open start view",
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
