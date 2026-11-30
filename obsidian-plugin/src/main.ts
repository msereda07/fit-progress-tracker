import { isAbsolute, join } from "path";
import { App, FileSystemAdapter, Notice, Plugin, PluginSettingTab, Setting, WorkspaceLeaf, normalizePath } from "obsidian";
import { Backend } from "./backend";
import { SubjectsView, VIEW_TYPE_SUBJECTS } from "./view";
import { register as registerInspector } from "./views/inspector";
import { openGraph, refreshGraphs, register as registerGraph } from "./views/graph";
import { OBSIDIAN_GRAPH_DEFAULTS, parseGraphConfig } from "./views/graph-forces";
import type { GraphConfig } from "./views/graph-forces";
import { toVaultPath } from "./views/graph-layout";
import { syncVaultFolder } from "./vault-sync";
import { MOODLE_ORIGIN, withSiteCookies } from "./session-model";
import { SiteSignIn } from "./views/sign-in";
import { register as registerStart, StartView, VIEW_TYPE as VIEW_TYPE_START } from "./views/start";
import { MoodleConnection } from "./session";
import { tagInput } from "./tag-input";
import { DEFAULT_HOSTS, FETCHED_ACTIVITIES, normalizeActivity, normalizeHost } from "../../packages/core/src/shared/whitelist";

export interface FitTrackerSettings {
	/** Link levels a live Moodle import follows from the course page (`--depth`); 0 is the course page only. */
	depth: number;
	/** Fetch whitelist of live Moodle imports: hosts (with subdomains) and activity types fetched beyond the course page. */
	allowHosts: string[];
	allowActivities: string[];
	/** Empty means: use the vault base path. */
	workspaceRoot: string;
	/** Empty means: use the last semester reported by list-semesters. */
	semester: string;
	rememberDevice: boolean;
	/** Study graph display/forces changed in its panel; absent means: follow the vault's Obsidian graph settings. */
	graph?: Partial<GraphConfig>;
}

/** File name of the bundled TS CLI, installed next to main.js. */
export const BUNDLED_CLI = "fpt-cli.mjs";

/** Range of the crawl depth setting. */
export const MAX_DEPTH = 5;

const DEFAULT_SETTINGS: FitTrackerSettings = {
	depth: 1,
	allowHosts: [...DEFAULT_HOSTS],
	allowActivities: [...FETCHED_ACTIVITIES],
	workspaceRoot: "",
	semester: "",
	rememberDevice: true,
};

export default class FitTrackerPlugin extends Plugin {
	settings: FitTrackerSettings = { ...DEFAULT_SETTINGS };

	async onload(): Promise<void> {
		await this.loadSettings();

		this.registerView(VIEW_TYPE_SUBJECTS, (leaf) => new SubjectsView(leaf, this));
		const moodle = new MoodleConnection(this.app, () => this.backend(), this.settings.rememberDevice, async (remember) => {
			this.settings.rememberDevice = remember;
			await this.saveSettings();
		});
		this.register(() => moodle.dispose());
		const inspector = registerInspector(this, {
			backend: () => this.backend(),
			openGraph: (semester, subject) => openGraph(this, { semester, subject }),
		});
		const sites = new SiteSignIn(this);
		registerGraph(this, {
			backend: () => this.backend(),
			importLinks: async ({ semester, subject }, urls) => {
				const moodlePayload = urls.some((url) => url.startsWith(`${MOODLE_ORIGIN}/`)) ? await moodle.payload() : null;
				const session = withSiteCookies(moodlePayload, await sites.cookies());
				await this.backend().importLinks(session, semester, subject, urls, () => {}).done;
				await this.backend().projectNotes(semester, subject);
				await this.syncVault(semester);
				await this.refreshViews();
			},
			context: async () => {
				const backend = this.backend();
				const semester = this.settings.semester || (await backend.listSemesters()).at(-1);
				if (!semester) return null;
				const subject = (await backend.listSubjects(semester))[0];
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
		const start = registerStart(this, {
			moodle,
			signIn: (request, context) => sites.signIn(request, context),
			siteCookies: () => sites.cookies(),
			rememberDevice: () => this.settings.rememberDevice,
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
				await this.syncVault(semester);
				await this.refreshViews();
			},
			browseSubjects: () => { void this.activateView(); },
			openCourse: ({ semester, code }) => { void openGraph(this, { semester, subject: code }); },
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
			void this.projectVaultNotes().catch((error: unknown) => {
				new Notice(`FIT Tracker: ${error instanceof Error ? error.message : String(error)}`);
			});
		});
	}

	/** Obsidian's own graph view settings (`<configDir>/graph.json`) over its defaults. */
	async obsidianGraphConfig(): Promise<GraphConfig> {
		const path = normalizePath(`${this.app.vault.configDir}/graph.json`);
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(path))) return { ...OBSIDIAN_GRAPH_DEFAULTS };
		try {
			return { ...OBSIDIAN_GRAPH_DEFAULTS, ...parseGraphConfig(JSON.parse(await adapter.read(path))) };
		} catch (error) {
			new Notice(`FIT Tracker: ignoring ${path}: ${error instanceof Error ? error.message : String(error)}`);
			return { ...OBSIDIAN_GRAPH_DEFAULTS };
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

	workspaceRoot(): string {
		return this.settings.workspaceRoot.trim() || this.vaultBasePath();
	}

	backend(): Backend {
		return new Backend({
			script: this.bundledCliPath(),
			depth: this.settings.depth,
			allowHosts: this.settings.allowHosts,
			allowActivities: this.settings.allowActivities,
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

	/** Shows what an import wrote into the semester folder in Obsidian at once (see syncVaultFolder). */
	async syncVault(semester: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) return;
		const folder = toVaultPath(join(this.workspaceRoot(), semester), adapter.getBasePath());
		if (isAbsolute(folder)) return; // the workspace is outside this vault
		await syncVaultFolder(adapter, folder, this.app.vault.getAllLoadedFiles().map((file) => file.path));
	}

	async refreshViews(): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_SUBJECTS)) {
			if (leaf.view instanceof SubjectsView) await leaf.view.refresh();
		}
		await refreshGraphs(this);
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_START)) {
			if (leaf.view instanceof StartView) await leaf.view.refresh();
		}
	}

	async loadSettings(): Promise<void> {
		// `binaryPath` (the removed CLI binary override) is dropped from older saved settings.
		const { binaryPath: _removed, ...saved } = ((await this.loadData()) ?? {}) as Partial<FitTrackerSettings> & { binaryPath?: unknown };
		this.settings = { ...DEFAULT_SETTINGS, ...saved };
		const depth = this.settings.depth;
		if (!Number.isInteger(depth) || depth < 0 || depth > MAX_DEPTH) this.settings.depth = DEFAULT_SETTINGS.depth;
		this.settings.allowHosts = savedList(saved.allowHosts, normalizeHost, DEFAULT_HOSTS);
		this.settings.allowActivities = savedList(saved.allowActivities, normalizeActivity, FETCHED_ACTIVITIES);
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
			.setName("Crawl depth")
			.setDesc("How many link levels a Moodle import follows from the course page. 0 imports the course page only; 1 (default) also the Moodle pages it links, such as activities. Higher values fetch much more.")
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

		this.whitelistSetting(
			"Allowed hosts",
			"Hosts a Moodle import fetches linked pages from, each with its subdomains. A URL activity is followed only to a listed host; other links stay links.",
			"host",
			"allowHosts",
			normalizeHost,
			DEFAULT_HOSTS,
		);
		this.whitelistSetting(
			"Allowed activity types",
			`Moodle activity types a Moodle import opens: ${FETCHED_ACTIVITIES.join(", ")}. Files on the course page are downloaded either way.`,
			"type",
			"allowActivities",
			normalizeActivity,
			FETCHED_ACTIVITIES,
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
	}

	private whitelistSetting(
		name: string,
		desc: string,
		noun: string,
		key: "allowHosts" | "allowActivities",
		normalize: (input: string) => string | undefined,
		defaults: readonly string[],
	): void {
		const setting = new Setting(this.containerEl).setName(name).setDesc(desc);
		tagInput(setting.controlEl, {
			values: this.plugin.settings[key],
			noun,
			normalize,
			onChange: async (values) => {
				this.plugin.settings[key] = values;
				await this.plugin.saveSettings();
			},
		});
		setting.addExtraButton((button) =>
			button
				.setIcon("rotate-ccw")
				.setTooltip("Restore defaults")
				.onClick(async () => {
					this.plugin.settings[key] = [...defaults];
					await this.plugin.saveSettings();
					this.display();
				}),
		);
	}

	hide(): void {
		void this.plugin.refreshViews();
	}
}

/** A saved whitelist cleaned entry by entry; anything but a list (a missing setting included) is the defaults. */
function savedList(saved: unknown, normalize: (input: string) => string | undefined, defaults: readonly string[]): string[] {
	if (!Array.isArray(saved)) return [...defaults];
	const cleaned = saved.map((v) => (typeof v === "string" ? normalize(v) : undefined)).filter((v): v is string => v !== undefined);
	return [...new Set(cleaned)];
}
