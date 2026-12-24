// main.ts: where the bundled CLI is looked up, and how saved settings load.
import { describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => {
	class Stub {
		constructor(..._args: unknown[]) {}
	}
	class Plugin {
		manifest: { dir?: string } = {};
		data: unknown = null;
		app: unknown = {};
		async loadData(): Promise<unknown> { return this.data; }
		async saveData(data: unknown): Promise<void> { this.data = data; }
	}
	class FileSystemAdapter {
		constructor(public base: string) {}
		getBasePath(): string { return this.base; }
	}
	return { Stub, Plugin, FileSystemAdapter };
});

vi.mock("obsidian", () => ({
	App: host.Stub,
	DropdownComponent: host.Stub,
	FileSystemAdapter: host.FileSystemAdapter,
	FuzzySuggestModal: host.Stub,
	ItemView: host.Stub,
	Modal: host.Stub,
	Notice: host.Stub,
	Plugin: host.Plugin,
	PluginSettingTab: host.Stub,
	Setting: host.Stub,
	SliderComponent: host.Stub,
	TFile: host.Stub,
	TFolder: host.Stub,
	ToggleComponent: host.Stub,
	WorkspaceLeaf: host.Stub,
	loadPdfJs: async () => ({}),
	normalizePath: (path: string) => path,
	setIcon: () => {},
	setTooltip: () => {},
}));

import FitTrackerPlugin, { BUNDLED_CLI, MAX_DEPTH } from "../src/main";

function plugin(options: { base?: string; dir?: string; data?: unknown } = {}): FitTrackerPlugin {
	const instance = new FitTrackerPlugin({} as never, {} as never) as unknown as {
		app: unknown; manifest: { dir?: string }; data: unknown;
	};
	instance.app = { vault: { adapter: options.base === undefined ? {} : new host.FileSystemAdapter(options.base) } };
	instance.manifest = { dir: options.dir };
	instance.data = options.data ?? null;
	return instance as unknown as FitTrackerPlugin;
}

describe("bundledCliPath", () => {
	it("is the bundled script next to main.js in the plugin folder", () => {
		const found = plugin({ base: "/vault", dir: ".obsidian/plugins/fit-tracker" }).bundledCliPath();
		expect(found).toBe(`/vault/.obsidian/plugins/fit-tracker/${BUNDLED_CLI}`);
		expect(BUNDLED_CLI).toBe("fpt-cli.mjs");
	});

	it("is empty without a filesystem vault or a plugin folder", () => {
		expect(plugin({ dir: ".obsidian/plugins/fit-tracker" }).bundledCliPath()).toBe("");
		expect(plugin({ base: "/vault" }).bundledCliPath()).toBe("");
	});
});

describe("loadSettings", () => {
	it("drops the removed CLI binary setting and keeps the others", async () => {
		const instance = plugin({ data: { binaryPath: "/home/me/bin/fit-progress-tracker", semester: "2026-2027/winter" } });
		await instance.loadSettings();
		expect("binaryPath" in instance.settings).toBe(false);
		expect(instance.settings.semester).toBe("2026-2027/winter");
	});

	it("defaults the crawl depth to 1 and replaces a saved value outside 0..MAX_DEPTH", async () => {
		const fresh = plugin();
		await fresh.loadSettings();
		expect(fresh.settings.depth).toBe(1);
		for (const [saved, loaded] of [[0, 0], [MAX_DEPTH, MAX_DEPTH], [MAX_DEPTH + 1, 1], [-1, 1], [1.5, 1], ["2", 1]] as const) {
			const instance = plugin({ data: { depth: saved } });
			await instance.loadSettings();
			expect(instance.settings.depth).toBe(loaded);
		}
	});

	it("defaults startPage and falls back to FIT Moodle when saved value is invalid", async () => {
		const fresh = plugin();
		await fresh.loadSettings();
		expect(fresh.settings.startPage).toBe("https://moodle.vut.cz/local/customfrontpage/index.php");
		const custom = plugin({ data: { startPage: "https://www.fit.vut.cz/study/course/IAL/" } });
		await custom.loadSettings();
		expect(custom.settings.startPage).toBe("https://www.fit.vut.cz/study/course/IAL/");
		const bad = plugin({ data: { startPage: "ftp://not-http.example/x" } });
		await bad.loadSettings();
		expect(bad.settings.startPage).toBe("https://moodle.vut.cz/local/customfrontpage/index.php");
	});

	it("defaults the URL and type whitelists, migrates legacy allowHosts, keeps emptied lists and cleans saved entries", async () => {
		const fresh = plugin();
		await fresh.loadSettings();
		expect(fresh.settings.allowUrls).toEqual(["moodle.vut.cz", "fit.vut.cz", "fit.vutbr.cz"]);
		expect(fresh.settings.allowTypes).toEqual(["doc", "web", "img", "code", "video"]);

		const emptied = plugin({ data: { allowUrls: [], allowTypes: [] } });
		await emptied.loadSettings();
		expect([emptied.settings.allowUrls, emptied.settings.allowTypes]).toEqual([[], []]);

		const messy = plugin({
			data: {
				allowUrls: ["WIS.fit.vut.cz", "https://www.fit.vut.cz/study/course/", 3, "not a url", "wis.fit.vut.cz"],
				allowTypes: ["DOC", "pdf", "video", "bogus", "video"],
			},
		});
		await messy.loadSettings();
		expect(messy.settings.allowUrls).toEqual(["wis.fit.vut.cz", "www.fit.vut.cz/study/course"]);
		expect(messy.settings.allowTypes).toEqual(["doc", "video"]);

		const legacy = plugin({ data: { allowHosts: ["custom.fit.vut.cz"], allowActivities: ["page"] } });
		await legacy.loadSettings();
		expect(legacy.settings.allowUrls).toEqual(["custom.fit.vut.cz"]);
		expect("allowHosts" in legacy.settings).toBe(false);
		expect("allowActivities" in legacy.settings).toBe(false);
		expect(legacy.settings.allowTypes).toEqual(["doc", "web", "img", "code", "video"]);
	});

	it("defaults cleanNames to false and loads saved boolean values", async () => {
		const fresh = plugin();
		await fresh.loadSettings();
		expect(fresh.settings.cleanNames).toBe(false);

		const enabled = plugin({ data: { cleanNames: true } });
		await enabled.loadSettings();
		expect(enabled.settings.cleanNames).toBe(true);

		const bad = plugin({ data: { cleanNames: "yes" } });
		await bad.loadSettings();
		expect(bad.settings.cleanNames).toBe(false);
	});
});
