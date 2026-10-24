import { join } from "path";
import { App, FileSystemAdapter, Notice, Plugin, PluginSettingTab, Setting, WorkspaceLeaf, normalizePath } from "obsidian";
import { Backend } from "./backend";
import { SubjectsView, VIEW_TYPE_SUBJECTS } from "./view";
import { register as registerInspector } from "./views/inspector";
import { openGraph, refreshGraphs, register as registerGraph } from "./views/graph";
import { OBSIDIAN_GRAPH_DEFAULTS, parseGraphConfig } from "./views/graph-forces";
import type { GraphConfig } from "./views/graph-forces";
import { register as registerStart, StartView, VIEW_TYPE as VIEW_TYPE_START } from "./views/start";
import { MoodleConnection } from "./session";

export interface FitTrackerSettings {
	binaryPath: string;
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

/** The `CLI binary` default before the bundled CLI existed; a saved copy of it means "not set". */
const LEGACY_BINARY_DEFAULT = "fit-progress-tracker";

const DEFAULT_SETTINGS: FitTrackerSettings = {
	/** Optional override (for example the Rust CLI). Empty means: run the bundled CLI. */
	binaryPath: "",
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
		registerGraph(this, {
			backend: () => this.backend(),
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
			binary: this.settings.binaryPath.trim(),
			script: this.bundledCliPath(),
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
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<FitTrackerSettings> | null) };
		if (this.settings.binaryPath.trim() === LEGACY_BINARY_DEFAULT) this.settings.binaryPath = "";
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
			.setName("CLI binary")
			.setDesc("Optional. Leave empty to use the CLI bundled with the plugin. Set a path to fit-progress-tracker (for example the Rust CLI) to override it. Used for imports and Moodle sessions; study edits run inside the plugin.")
			.addText((text) =>
				text
					.setPlaceholder("Bundled CLI")
					.setValue(this.plugin.settings.binaryPath)
					.onChange(async (value) => {
						this.plugin.settings.binaryPath = value;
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
	}

	hide(): void {
		void this.plugin.refreshViews();
	}
}
