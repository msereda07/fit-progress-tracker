// main.ts: where the bundled CLI is looked up, and the migration of the pre-bundle `CLI binary` default.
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
	normalizePath: (path: string) => path,
	setIcon: () => {},
	setTooltip: () => {},
}));

import FitTrackerPlugin, { BUNDLED_CLI } from "../src/main";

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
	it("migrates the old default CLI binary to empty, which means the bundled CLI", async () => {
		for (const saved of ["fit-progress-tracker", "  fit-progress-tracker "]) {
			const instance = plugin({ data: { binaryPath: saved, semester: "2026-2027/winter" } });
			await instance.loadSettings();
			expect(instance.settings.binaryPath).toBe("");
			expect(instance.settings.semester).toBe("2026-2027/winter");
		}
	});

	it("keeps an explicit CLI path and defaults to empty", async () => {
		const explicit = plugin({ data: { binaryPath: "/home/me/.cargo/bin/fit-progress-tracker" } });
		await explicit.loadSettings();
		expect(explicit.settings.binaryPath).toBe("/home/me/.cargo/bin/fit-progress-tracker");
		const fresh = plugin();
		await fresh.loadSettings();
		expect(fresh.settings.binaryPath).toBe("");
	});
});
