import { existsSync } from "fs";
import { mkdir, rename, rmdir } from "fs/promises";
import { dirname, isAbsolute, join, relative } from "path";
import { App, FileSystemAdapter, Notice, Plugin, PluginSettingTab, Setting, TFolder, WorkspaceLeaf, loadPdfJs, normalizePath } from "obsidian";
import { NEXTCLOUD_ORIGIN, shareToken } from "../../packages/core/src/shared/nextcloud";
import { SHARED_DIR, sharedAddress } from "../../packages/core/src/storage/shared";
import { Backend } from "./backend";
import { PageCounts, type PdfReader } from "./page-count";
import { parseSharedSettings, remotePath, type SharedSettings } from "./shared-model";
import { SubjectsView, VIEW_TYPE_SUBJECTS } from "./view";
import { InspectorView, VIEW_TYPE_INSPECTOR, register as registerInspector } from "./views/inspector";
import { VIEW_TYPE_GRAPH, focusGraphFolder, openGraph, refreshGraphs, register as registerGraph } from "./views/graph";
import { type KnownSubjectFolder, normalizeFolderPath, resolveFolderTarget } from "./views/graph-folder";
import { OBSIDIAN_GRAPH_DEFAULTS, parseGraphConfig } from "./views/graph-forces";
import type { GraphConfig } from "./views/graph-forces";
import { toVaultPath } from "./views/graph-layout";
import { syncVaultFolder } from "./vault-sync";
import { MOODLE_ORIGIN, withSiteCookies } from "./session-model";
import { SiteSignIn } from "./views/sign-in";
import { ObsidianBrowser } from "./views/browser";
import { register as registerStart, StartView, VIEW_TYPE as VIEW_TYPE_START } from "./views/start";
import { SharedMaterials } from "./views/shared";
import { MoodleConnection } from "./session";
import {
	DEFAULT_ALLOWED_TYPES,
	DEFAULT_ALLOWED_URLS,
	DEFAULT_START_PAGE,
	FETCH_TYPES,
	TYPE_META,
	normalizeStartPage,
	normalizeType,
	normalizeUrlRule,
	type FetchType,
} from "../../packages/core/src/shared/whitelist";

export interface FitTrackerSettings {
	/** Default start page URL for crawling (FIT Moodle by default). */
	startPage: string;
	/** Link levels a crawl follows from the start page (`--depth`); 0 is the start page only. */
	depth: number;
	/** Whitelist 1: allowed page URLs (hosts with subdomains, or host/path prefixes). */
	allowUrls: string[];
	/** Whitelist 2: enabled content types (doc, web, img, code, video). */
	allowTypes: FetchType[];
	/** Clean fetched file, page, and section names (decode URL escapes, replace underscores, strip Moodle boilerplate). */
	cleanNames: boolean;
	/** Empty means: use the vault base path. */
	workspaceRoot: string;
	/** Empty means: use the last semester reported by list-semesters. */
	semester: string;
	rememberDevice: boolean;
	/** Study graph display/forces changed in its panel; absent means: follow the vault's Obsidian graph settings. */
	graph?: Partial<GraphConfig>;
	/** Files from the FIT Nextcloud share, per subject. The link itself is in Obsidian's secret storage. */
	shared: SharedSettings;
}

/** File name of the bundled TS CLI, installed next to main.js. */
export const BUNDLED_CLI = "fpt-cli.mjs";

/** Page counts of documents, next to main.js: they can always be counted again, so they are not in data.json. */
export const PAGE_COUNTS = "page-counts.json";

/** Range of the crawl depth setting. */
export const MAX_DEPTH = 5;

const DEFAULT_SETTINGS: FitTrackerSettings = {
	startPage: DEFAULT_START_PAGE,
	depth: 1,
	allowUrls: [...DEFAULT_ALLOWED_URLS],
	allowTypes: [...DEFAULT_ALLOWED_TYPES],
	cleanNames: false,
	workspaceRoot: "",
	semester: "",
	rememberDevice: true,
	shared: parseSharedSettings(null),
};

/** Reads PDF files with Obsidian's own PDF.js. A broken or encrypted file rejects; nothing is shown for it. */
async function openPdfs(): Promise<PdfReader> {
	interface PdfWorker { destroy(): void }
	const pdfjs = (await loadPdfJs()) as {
		PDFWorker: new () => PdfWorker;
		getDocument(source: { data: Uint8Array; worker: PdfWorker; verbosity: number }): { promise: Promise<{ numPages: number }>; destroy(): Promise<void> };
	};
	// Without it PDF.js starts a new worker for every file, which takes far longer than the counting.
	const worker = new pdfjs.PDFWorker();
	return {
		pages: async (data) => {
			const task = pdfjs.getDocument({ data, worker, verbosity: 0 });
			try {
				return (await task.promise).numPages;
			} finally {
				await task.destroy();
			}
		},
		close: () => worker.destroy(),
	};
}

export default class FitTrackerPlugin extends Plugin {
	settings: FitTrackerSettings = { ...DEFAULT_SETTINGS };
	/** Most recently clicked folder path in Obsidian's left File Explorer (vault-relative, normalized). */
	private lastSelectedFolder: string | null = null;
	shared!: SharedMaterials;

	async onload(): Promise<void> {
		await this.loadSettings();

		const openSettings = (): void => {
			this.settingApi()?.open?.();
			this.settingApi()?.openTabById?.(this.manifest.id);
		};
		this.shared = new SharedMaterials(this.app, {
			backend: () => this.backend(),
			settings: () => this.settings.shared,
			saveSettings: () => this.saveSettings(),
			openSettings,
			showSubjects: () => this.showSubjects(),
			openGraph: (semester, subject) => void openGraph(this, { semester, subject }),
			changed: () => {
				for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_SUBJECTS)) {
					if (leaf.view instanceof SubjectsView) leaf.view.paintShared();
				}
				for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_START)) {
					if (leaf.view instanceof StartView) leaf.view.renderCatalogSection();
				}
			},
			synced: async (semester, subject) => {
				await this.syncVault(semester, subject);
				await this.refreshViews();
			},
			move: (from, to) => this.moveFolder(from, to),
		});
		this.register(() => this.shared.dispose());

		this.registerView(VIEW_TYPE_SUBJECTS, (leaf) => new SubjectsView(leaf, this));
		const moodle = new MoodleConnection(this.app, () => this.backend(), this.settings.rememberDevice, async (remember) => {
			this.settings.rememberDevice = remember;
			await this.saveSettings();
		});
		this.register(() => moodle.dispose());
		const sites = new SiteSignIn(this);
		const browser = new ObsidianBrowser(this.app, {
			moodleCookies: () => moodle.authCookies(),
			siteCookies: () => sites.cookies(),
			rememberDevice: () => this.settings.rememberDevice,
		});
		browser.register(this);
		this.register(moodle.onDisconnect(() => browser.clearSyncedAuth()));
		const openUrl = (url: string): Promise<void> => browser.openUrl(url);

		const importNode = async (
			{ semester, subject }: { semester: string; subject: string },
			target: { url: string; parentId: string | null },
		): Promise<void> => {
			const remote = remotePath(target.url);
			if (remote !== null) return this.shared.download(semester, subject, [remote]);
			const moodlePayload = moodle.state === "connected" ? await moodle.payload().catch(() => null) : null;
			const session = withSiteCookies(moodlePayload, await sites.cookies());
			await this.backend().importNode(session, semester, subject, target.url, target.parentId, () => {}).done;
			await this.backend().projectNotes(semester, subject);
			await this.syncVault(semester, subject);
			await this.refreshViews();
		};

		const scanNode = async (
			{ semester, subject }: { semester: string; subject: string },
			url: string,
		) => {
			const moodlePayload = moodle.state === "connected" ? await moodle.payload().catch(() => null) : null;
			const session = withSiteCookies(moodlePayload, await sites.cookies());
			return this.backend().scanNode(session, semester, subject, url);
		};

		const pages = this.pageCounts();
		const inspector = registerInspector(this, {
			backend: () => this.backend(),
			pages,
			openGraph: (semester, subject) => openGraph(this, { semester, subject }),
			openUrl,
			openSettings,
			importNode,
			confirmDelete: ({ semester, subject }, itemId) => this.shared.confirmDelete(semester, subject, itemId),
			downloadDeleted: ({ semester, subject }, paths) => this.shared.download(semester, subject, paths),
			listItems: (semester, subject) => this.shared.listItems(semester, subject),
		});

		registerGraph(this, {
			backend: () => this.backend(),
			pages,
			nextcloud: {
				connected: () => this.shared.connected(),
				load: (code, again) => this.shared.load(code, again),
				withRemote: (semester, code, local) => this.shared.withRemote(semester, code, local),
				fetch: (semester, code, onEvent, all) => this.shared.fetch(semester, code, onEvent, all),
				download: (semester, subject, paths) => this.shared.download(semester, subject, paths),
				pick: async (shown) => {
					const semester = shown ?? (await this.currentSemester());
					if (semester === "") {
						new Notice("Add a semester in the study workspace first.");
						return null;
					}
					const code = await this.shared.pick(semester);
					return code === null ? null : { semester, subject: sharedAddress(code) };
				},
			},
			openUrl,
			scanNode,
			importNode,
			deleteNode: async ({ semester, subject }, itemId) => {
				if (!(await this.shared.confirmDelete(semester, subject, itemId))) return;
				await this.backend().deleteNode(semester, subject, itemId);
				await this.backend().projectNotes(semester, subject);
				await this.syncVault(semester, subject);
			},
			importLinks: async ({ semester, subject }, urls) => {
				const moodlePayload = urls.some((url) => url.startsWith(`${MOODLE_ORIGIN}/`)) ? await moodle.payload() : null;
				const session = withSiteCookies(moodlePayload, await sites.cookies());
				await this.backend().importLinks(session, semester, subject, urls, () => {}).done;
				await this.backend().projectNotes(semester, subject);
				await this.syncVault(semester, subject);
				await this.refreshViews();
			},
			context: async () => {
				const candidateFolder =
					this.lastSelectedFolder ?? this.app.workspace.getActiveFile()?.parent?.path ?? null;
				if (candidateFolder !== null) {
					const subjects = await this.collectKnownSubjectFolders();
					const target = resolveFolderTarget(candidateFolder, subjects);
					if (target.kind === "subject") {
						return { semester: target.semester, subject: target.subject };
					}
					if (target.kind === "section") {
						return { semester: target.semester, subject: target.subject, folder: target.relativeFolder };
					}
					if (this.lastSelectedFolder !== null) return null;
				}
				const semester = await this.currentSemester();
				if (!semester) return null;
				const subject = (await this.backend().listSubjects(semester))[0];
				return subject ? { semester, subject: subject.code } : null;
			},
			onSelect: (selection) => {
				void inspector.select(selection);
			},
			onSubjectChange: () => {
				void inspector.select(null);
			},
			graphConfig: {
				load: async () => ({ ...(await this.obsidianGraphConfig()), ...parseGraphConfig(this.settings.graph) }),
				save: async (config) => {
					this.settings.graph = config;
					await this.saveSettings();
				},
				reset: async () => {
					delete this.settings.graph;
					await this.saveSettings();
					return this.obsidianGraphConfig();
				},
			},
		});

		// Hook Obsidian's left File Explorer folder clicks so the study graph shows only the selected folder
		// and zooms smoothly to clicked subfolders/sections.
		this.registerDomEvent(document, "click", (event: MouseEvent) => {
			const target = event.target as HTMLElement | null;
			const folderEl = target?.closest?.(".nav-folder-title[data-path]") as HTMLElement | null;
			if (!folderEl) return;
			if (!folderEl.closest('.workspace-leaf-content[data-type="file-explorer"]')) return;
			const folderPath = folderEl.getAttribute("data-path");
			if (folderPath === null) return;
			void this.handleFolderSelection(folderPath, false);
		});

		// Right-click any folder in the left File Explorer to open or focus it in the Study Graph.
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!(file instanceof TFolder)) return;
				menu.addItem((item) =>
					item
						.setTitle("Show folder in Study Graph")
						.setIcon("network")
						.onClick(() => {
							void this.handleFolderSelection(file.path, true);
						}),
				);
			}),
		);

		const start = registerStart(this, {
			moodle,
			shared: this.shared,
			signIn: (request, context) => sites.signIn(request, context),
			siteCookies: () => sites.cookies(),
			rememberDevice: () => this.settings.rememberDevice,
			startPage: () => this.settings.startPage,
			crawlSettings: () => ({
				depth: this.settings.depth,
				allowUrls: [...this.settings.allowUrls],
				allowTypes: [...this.settings.allowTypes],
				cleanNames: this.settings.cleanNames,
			}),
			updateCrawlSettings: async (patch) => {
				if (typeof patch.depth === "number" && Number.isInteger(patch.depth)) {
					this.settings.depth = Math.max(0, Math.min(MAX_DEPTH, patch.depth));
				}
				if (patch.allowUrls !== undefined) this.settings.allowUrls = [...patch.allowUrls];
				if (patch.allowTypes !== undefined) this.settings.allowTypes = [...patch.allowTypes];
				if (typeof patch.cleanNames === "boolean") this.settings.cleanNames = patch.cleanNames;
				await this.saveSettings();
			},
			openSettings,
			backend: () => this.backend(),
			workspaceRoot: () => this.workspaceRoot(),
			vaultBasePath: () => this.vaultBasePath(),
			semester: () => this.settings.semester,
			setSemester: async (semester) => {
				this.settings.semester = semester;
				await this.saveSettings();
			},
			onImported: async ({ semester, code }) => {
				await this.backend().projectNotes(semester, code);
				await this.syncVault(semester, code);
				await this.refreshViews();
			},
			browseSubjects: () => { void this.activateView(); },
			openCourse: ({ semester, code }) => { void openGraph(this, { semester, subject: code }); },
			openUrl,
		});
		this.addRibbonIcon("graduation-cap", "Open study workspace", () => {
			void start.reveal();
		});
		this.addCommand({
			id: "open-study-workspace",
			name: "Open study workspace",
			callback: () => { void start.reveal(); },
		});
		this.addCommand({
			id: "open-subjects",
			name: "Open subjects panel",
			callback: () => {
				void this.activateView();
			},
		});
		this.addSettingTab(new FitTrackerSettingTab(this.app, this));
		this.app.workspace.onLayoutReady(() => {
			void moodle.restore();
			void this.currentSemester().then((semester) => this.shared.checkAtStart(semester)).catch(() => {});
			void this.projectVaultNotes().catch((error: unknown) => {
				new Notice(`FIT Tracker: ${error instanceof Error ? error.message : String(error)}`);
			});
		});
	}

	/** The chosen semester, else the latest one; "" in an empty workspace. */
	async currentSemester(): Promise<string> {
		return this.settings.semester || ((await this.backend().listSemesters()).at(-1) ?? "");
	}

	/** Lists all tracked subjects and the shared lists across semesters as vault-relative folder paths. */
	private async collectKnownSubjectFolders(): Promise<KnownSubjectFolder[]> {
		const backend = this.backend();
		const base = this.vaultBasePath();
		const found = new Map<string, KnownSubjectFolder>();
		const add = (semester: string, subject: string): void => {
			const folder = backend.folderOf(semester, subject);
			if (folder === null) return;
			const vaultPath = normalizeFolderPath(toVaultPath(folder, base));
			if (!found.has(vaultPath)) found.set(vaultPath, { semester, subject, vaultPath });
		};
		// The newest first: subjects of two years can have the same shared materials.
		for (const semester of (await backend.listSemesters().catch(() => [] as string[])).reverse()) {
			const subjects = await backend.listSubjects(semester).catch(() => []);
			for (const { code } of subjects) {
				add(semester, code);
				if (this.shared.hasList(semester, code)) add(semester, sharedAddress(code));
			}
		}
		const current = await this.currentSemester();
		if (current !== "") for (const code of backend.separateCodes()) add(current, sharedAddress(code));
		return [...found.values()];
	}

	/** Moves a folder of the workspace. In the vault Obsidian does it, which also keeps links to its files right. */
	private async moveFolder(from: string, to: string): Promise<void> {
		const { vault, fileManager } = this.app;
		const base = this.vaultBasePath();
		const [source, target] = [toVaultPath(from, base), toVaultPath(to, base)];
		const folder = isAbsolute(source) || isAbsolute(target) ? null : vault.getAbstractFileByPath(source);
		if (folder === null) {
			await mkdir(dirname(to), { recursive: true });
			await rename(from, to);
		} else {
			if (!existsSync(dirname(to))) await vault.createFolder(dirname(target));
			await fileManager.renameFile(folder, target);
		}
		// Only an empty one goes.
		if (relative(this.workspaceRoot(), dirname(from)) === SHARED_DIR) await rmdir(dirname(from)).catch(() => {});
	}

	private async handleFolderSelection(folderPath: string, openIfClosed: boolean): Promise<void> {
		const norm = normalizeFolderPath(folderPath);
		this.lastSelectedFolder = norm;
		if (!openIfClosed && this.app.workspace.getLeavesOfType(VIEW_TYPE_GRAPH).length === 0) return;
		const subjects = await this.collectKnownSubjectFolders();
		const target = resolveFolderTarget(norm, subjects);
		await focusGraphFolder(this, target, openIfClosed);
	}

	/** Obsidian's own graph view settings (`<configDir>/graph.json`) over its defaults. */
	async obsidianGraphConfig(): Promise<GraphConfig> {
		const path = normalizePath(`${this.app.vault.configDir}/graph.json`);
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(path))) return { ...OBSIDIAN_GRAPH_DEFAULTS, nodeColors: {} };
		try {
			return { ...OBSIDIAN_GRAPH_DEFAULTS, nodeColors: {}, ...parseGraphConfig(JSON.parse(await adapter.read(path))) };
		} catch (error) {
			new Notice(`FIT Tracker: ignoring ${path}: ${error instanceof Error ? error.message : String(error)}`);
			return { ...OBSIDIAN_GRAPH_DEFAULTS, nodeColors: {} };
		}
	}

	vaultBasePath(): string {
		const adapter = this.app.vault.adapter;
		return adapter instanceof FileSystemAdapter ? adapter.getBasePath() : "";
	}

	/** Absolute path of the bundled CLI next to main.js, or "" if the plugin folder is unknown (non-filesystem vault). */
	bundledCliPath(): string {
		const base = this.vaultBasePath();
		const dir = this.manifest.dir;
		return base !== "" && dir ? join(base, dir, BUNDLED_CLI) : "";
	}

	/** Undefined when the plugin folder is unknown (non-filesystem vault). */
	private pageCounts(): PageCounts | undefined {
		const base = this.vaultBasePath();
		const dir = this.manifest.dir;
		return base !== "" && dir ? new PageCounts({ cacheFile: join(base, dir, PAGE_COUNTS), base, openPdfs }) : undefined;
	}

	workspaceRoot(): string {
		return this.settings.workspaceRoot.trim() || this.vaultBasePath();
	}

	backend(): Backend {
		return new Backend({
			script: this.bundledCliPath(),
			depth: this.settings.depth,
			allowUrls: this.settings.allowUrls,
			allowTypes: this.settings.allowTypes,
			cleanNames: this.settings.cleanNames,
			separateShared: this.settings.shared.separate,
			root: this.workspaceRoot(),
			onStudyChanged: async () => { await this.refreshViews(); },
		});
	}

	private async projectVaultNotes(): Promise<void> {
		const backend = this.backend();
		for (const semester of await backend.listSemesters()) {
			for (const subject of await backend.listSubjects(semester)) {
				await backend.projectNotes(semester, subject.code);
			}
		}
	}

	/** Obsidian's settings window; not part of its public API. */
	private settingApi(): { open?: () => void; close?: () => void; openTabById?: (id: string) => void } | undefined {
		return (this.app as unknown as { setting?: ReturnType<FitTrackerPlugin["settingApi"]> }).setting;
	}

	/** Leaves the settings for the FIT subjects panel. */
	showSubjects(): void {
		this.settingApi()?.close?.();
		void this.activateView();
	}

	async activateView(): Promise<void> {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_SUBJECTS)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			if (!leaf) return;
			await leaf.setViewState({ type: VIEW_TYPE_SUBJECTS, active: true });
		}
		await workspace.revealLeaf(leaf);
	}

	/** Shows what an import wrote into the subject (or semester) folder in Obsidian at once (see syncVaultFolder). */
	async syncVault(semester: string, subject?: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) return;
		const base = adapter.getBasePath();
		const semesterFolder = toVaultPath(join(this.workspaceRoot(), semester), base);
		if (isAbsolute(semesterFolder)) return; // the workspace is outside this vault
		let targetFolder = semesterFolder;
		if (subject) {
			const folder = this.backend().folderOf(semester, subject);
			const candidate = folder === null ? semesterFolder : toVaultPath(folder, base);
			if (!isAbsolute(candidate) && (await adapter.exists(candidate))) {
				targetFolder = candidate;
			}
		}
		await syncVaultFolder(adapter, targetFolder, this.app.vault.getAllLoadedFiles().map((file) => file.path));
	}

	async refreshViews(): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_SUBJECTS)) {
			if (leaf.view instanceof SubjectsView) await leaf.view.refresh();
		}
		await refreshGraphs(this);
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_INSPECTOR)) {
			if (leaf.view instanceof InspectorView) await leaf.view.reload();
		}
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_START)) {
			if (leaf.view instanceof StartView) await leaf.view.refresh();
		}
	}

	async loadSettings(): Promise<void> {
		// Drop removed settings (`binaryPath`, `allowActivities`) and migrate legacy `allowHosts` -> `allowUrls`.
		const {
			binaryPath: _removedBinary,
			allowHosts: legacyHosts,
			allowActivities: _removedActivities,
			...saved
		} = ((await this.loadData()) ?? {}) as Partial<FitTrackerSettings> & {
			binaryPath?: unknown;
			allowHosts?: unknown;
			allowActivities?: unknown;
		};
		this.settings = { ...DEFAULT_SETTINGS, ...saved };
		this.settings.startPage =
			(typeof saved.startPage === "string" ? normalizeStartPage(saved.startPage) : undefined) ?? DEFAULT_START_PAGE;
		const depth = this.settings.depth;
		if (!Number.isInteger(depth) || depth < 0 || depth > MAX_DEPTH) this.settings.depth = DEFAULT_SETTINGS.depth;
		const rawUrls = saved.allowUrls !== undefined ? saved.allowUrls : legacyHosts;
		this.settings.allowUrls = savedList(rawUrls, normalizeUrlRule, DEFAULT_ALLOWED_URLS);
		this.settings.allowTypes = savedList(saved.allowTypes, normalizeType, DEFAULT_ALLOWED_TYPES);
		this.settings.shared = parseSharedSettings(saved.shared);
		this.settings.cleanNames = typeof saved.cleanNames === "boolean" ? saved.cleanNames : DEFAULT_SETTINGS.cleanNames;
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}

class FitTrackerSettingTab extends PluginSettingTab {
	private readonly plugin: FitTrackerPlugin;

	constructor(app: App, plugin: FitTrackerPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Start page")
			.setDesc("Default URL where a new crawl begins (defaults to FIT Moodle).")
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_START_PAGE)
					.setValue(this.plugin.settings.startPage)
					.onChange(async (value) => {
						const normalized = normalizeStartPage(value);
						if (normalized) {
							this.plugin.settings.startPage = normalized;
							await this.plugin.saveSettings();
						}
					}),
			)
			.addExtraButton((button) =>
				button
					.setIcon("rotate-ccw")
					.setTooltip("Restore default start page")
					.onClick(async () => {
						this.plugin.settings.startPage = DEFAULT_START_PAGE;
						await this.plugin.saveSettings();
						this.display();
					}),
			);

		new Setting(containerEl)
			.setName("Crawl depth")
			.setDesc("Link levels a crawl follows from the start page (0 = start page only).")
			.addSlider((slider) =>
				slider
					.setLimits(0, MAX_DEPTH, 1)
					.setValue(this.plugin.settings.depth)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.depth = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Allowed page URLs")
			.setDesc("Comma-separated hosts or host/path prefixes (e.g. moodle.vut.cz, fit.vut.cz/course). Subdomains are included.")
			.addTextArea((text) =>
				text
					.setPlaceholder(DEFAULT_ALLOWED_URLS.join(", "))
					.setValue(this.plugin.settings.allowUrls.join(", "))
					.onChange(async (value) => {
						const urls = value.split(",").map((u) => u.trim()).filter((u) => u !== "");
						const normalized = urls.map((u) => normalizeUrlRule(u)).filter((u): u is string => u !== undefined);
						this.plugin.settings.allowUrls = [...new Set(normalized)];
						await this.plugin.saveSettings();
					}),
			)
			.addExtraButton((button) =>
				button
					.setIcon("rotate-ccw")
					.setTooltip("Reset to defaults")
					.onClick(async () => {
						this.plugin.settings.allowUrls = [...DEFAULT_ALLOWED_URLS];
						await this.plugin.saveSettings();
						this.display();
					}),
			);

		new Setting(containerEl)
			.setName("Allowed content types")
			.setDesc("Toggle which resource types the crawler fetches automatically.")
			.addExtraButton((button) =>
				button
					.setIcon("check-square")
					.setTooltip("Enable all")
					.onClick(async () => {
						this.plugin.settings.allowTypes = [...DEFAULT_ALLOWED_TYPES];
						await this.plugin.saveSettings();
						this.display();
					}),
			);

		// Add checkboxes for each fetch type
		for (const type of FETCH_TYPES) {
			const meta = TYPE_META[type];
			new Setting(containerEl)
				.setName(meta.label)
				.setDesc(meta.desc)
				.addToggle((toggle) =>
					toggle
						.setValue(this.plugin.settings.allowTypes.includes(type))
						.onChange(async (value) => {
							if (value) {
								if (!this.plugin.settings.allowTypes.includes(type)) {
									this.plugin.settings.allowTypes.push(type);
								}
							} else {
								this.plugin.settings.allowTypes = this.plugin.settings.allowTypes.filter((t) => t !== type);
							}
							await this.plugin.saveSettings();
						}),
				);
		}

		new Setting(containerEl)
			.setName("Clean names on fetch")
			.setDesc("Tidy fetched file, page, and section names (decode URL escapes, replace underscores with spaces, remove Moodle boilerplate).")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.cleanNames)
					.onChange(async (value) => {
						this.plugin.settings.cleanNames = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Workspace root")
			.setDesc("Folder holding the semester folders. Leave empty to use the vault folder.")
			.addText((text) =>
				text
					.setPlaceholder(this.plugin.vaultBasePath())
					.setValue(this.plugin.settings.workspaceRoot)
					.onChange(async (value) => {
						this.plugin.settings.workspaceRoot = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Semester")
			.setDesc("YEAR/TERM, for example 2026-2027/winter. Leave empty to use the latest semester.")
			.addText((text) =>
				text
					.setPlaceholder("2026-2027/winter")
					.setValue(this.plugin.settings.semester)
					.onChange(async (value) => {
						this.plugin.settings.semester = value.trim();
						await this.plugin.saveSettings();
					}),
			);

		this.displayShared();
	}

	private displayShared(): void {
		const { containerEl } = this;
		const { shared } = this.plugin;
		const connected = shared.connected();
		new Setting(containerEl).setName("Shared materials (Nextcloud)").setHeading();
		const row = new Setting(containerEl).setName("Share link");
		const semester = (): Promise<string> => this.plugin.currentSemester().catch(() => "");
		// Must not return the row: a Setting has its own `then`, so a promise of one never settles and Obsidian hangs.
		const describe = async (): Promise<void> => {
			row.setDesc(
				connected
					? "Checking the link..."
					: "Paste the public link to the shared folder. It is checked once, and then you choose which subjects to download.",
			);
			if (connected) row.setDesc(await shared.status(await semester()));
		};
		void describe();
		row.addText((text) => {
			const submit = async (): Promise<void> => {
				const link = text.getValue();
				if (link.trim() === "") return;
				if (shareToken(link) === null) {
					row.setDesc(`This is not a link of the form ${NEXTCLOUD_ORIGIN}/s/...`);
					return;
				}
				text.setValue("");
				void describe();
				if (await shared.connect(link, await semester())) this.display();
			};
			text.setPlaceholder(connected ? "Paste a new link to replace it" : `${NEXTCLOUD_ORIGIN}/s/...`);
			text.inputEl.type = "password";
			text.inputEl.ariaLabel = "Share link";
			text.inputEl.addEventListener("change", () => void submit());
			// The pasted text is in the field a moment later.
			text.inputEl.addEventListener("paste", () => window.setTimeout(() => void submit()));
		});
		new Setting(containerEl)
			.setName("One folder for all subjects")
			.setDesc(
				`On: everything from Nextcloud is in ${SHARED_DIR}/<subject> at the top of your workspace. Off: each subject has its own ${SHARED_DIR} folder; ` +
					"only subjects that are not in your workspace stay at the top. Files that are already downloaded are moved.",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.shared.separate).onChange(async (on) => {
					toggle.setDisabled(true);
					try {
						const stayed = await shared.setSeparate(on);
						if (stayed.length > 0) new Notice(`Not moved, because the new folder already exists: ${stayed.join(", ")}`);
					} catch (error) {
						new Notice(`FIT Tracker: ${error instanceof Error ? error.message : String(error)}`);
					}
					await this.plugin.refreshViews();
					this.display();
				}),
			);
		if (!connected) return;
		row.addButton((button) => button.setButtonText("Choose subjects").setCta().onClick(() => this.plugin.showSubjects()));
		row.addButton((button) =>
			button
				.setButtonText("Disconnect")
				.setTooltip("Forget the link. Downloaded files stay.")
				.onClick(async () => {
					await shared.disconnect();
					this.display();
				}),
		);
	}

	hide(): void {
		void this.plugin.refreshViews();
	}
}

/** A saved whitelist cleaned entry by entry; anything but a list (a missing setting included) is the defaults. */
function savedList<T extends string>(saved: unknown, normalize: (input: string) => T | undefined, defaults: readonly T[]): T[] {
	if (!Array.isArray(saved)) return [...defaults];
	const cleaned = saved.map((v) => (typeof v === "string" ? normalize(v) : undefined)).filter((v): v is T => v !== undefined);
	return [...new Set(cleaned)];
}
