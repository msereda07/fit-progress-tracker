import { existsSync } from "fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join, relative } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceLeaf } from "obsidian";
import { Backend, BackendError } from "../src/backend";
import type { ListItemsResult, NextcloudSyncResult, Subject } from "../src/contract";
import type FitTrackerPlugin from "../src/main";
import { CHARS_PER_PAGE, PageCounts } from "../src/page-count";

const host = vi.hoisted(() => {
	class Element {
		children: Element[] = [];
		parent: Element | null = null;
		attrs: Record<string, string> = {};
		events = new Map<string, (event?: unknown) => unknown>();
		textContent = "";
		value = "";
		disabled = false;
		checked = false;
		open = false;
		clientWidth = 900;
		clientHeight = 600;
		styleProps: Record<string, string> = {};
		style = {
			setProperty: (name: string, value: string) => {
				this.styleProps[name] = value;
			},
			removeProperty: (name: string) => {
				delete this.styleProps[name];
			},
		};
		constructor(public tag = "div") {}
		createEl(tag: string, options: { text?: string; cls?: string; attr?: Record<string, string>; type?: string } = {}) {
			const element = new Element(tag);
			element.textContent = options.text ?? "";
			element.attrs = { ...options.attr, class: options.cls ?? "" };
			if (options.type) element.attrs.type = options.type;
			this.appendChild(element);
			return element;
		}
		createDiv(options = {}) { return this.createEl("div", options); }
		createSpan(options = {}) { return this.createEl("span", options); }
		setText(text: string) { this.textContent = text; }
		setAttr(name: string, value: string) { this.attrs[name] = value; }
		setAttribute(name: string, value: string) { this.setAttr(name, value); }
		private classList(): string[] {
			return (this.attrs.class ?? "").split(/\s+/).filter(Boolean);
		}
		hasClass(name: string): boolean {
			return this.classList().includes(name);
		}
		addClass(...names: string[]) {
			const next = new Set(this.classList());
			for (const name of names) if (name) next.add(name);
			this.attrs.class = [...next].join(" ");
		}
		removeClass(...names: string[]) {
			const drop = new Set(names);
			this.attrs.class = this.classList().filter((c) => !drop.has(c)).join(" ");
		}
		toggleClass(name: string, force?: boolean) {
			if (force === undefined) {
				if (this.hasClass(name)) this.removeClass(name);
				else this.addClass(name);
			} else if (force) {
				this.addClass(name);
			} else {
				this.removeClass(name);
			}
		}
		empty() { this.children = []; }
		focus() {}
		appendChild(element: Element) { element.parent = this; this.children.push(element); }
		remove() {
			if (this.parent) this.parent.children = this.parent.children.filter(element => element !== this);
		}
		addEventListener(name: string, callback: (event?: unknown) => unknown) { this.events.set(name, callback); }
		all(): Element[] { return [this, ...this.children.flatMap(child => child.all())]; }
	}
	/** Handlers of vault events, by event name. */
	const vaultEvents: { name: string; handler: (file: { path: string }, oldPath?: string) => void }[] = [];
	class FileSystemAdapter { base = ""; getBasePath() { return this.base; } }
	const app = {
		vault: {
			adapter: new FileSystemAdapter(),
			on(name: string, handler: (file: { path: string }, oldPath?: string) => void) {
				const ref = { name, handler };
				vaultEvents.push(ref);
				return ref;
			},
		},
		workspace: {
			requestSaveLayout: vi.fn(),
			getLeaf: vi.fn(),
			revealLeaf: vi.fn(async () => {}),
		},
		viewRegistry: {
			getViewCreatorByType: vi.fn((_type: string) => undefined as unknown),
		},
	};
	class ItemView {
		contentEl = new Element();
		app = app;
		private refs: unknown[] = [];
		constructor(public leaf: unknown) {}
		async setState() {}
		register() {}
		registerEvent(ref: unknown) { this.refs.push(ref); }
		/** What Obsidian does when it closes a view. */
		unload() { for (const ref of this.refs) vaultEvents.splice(vaultEvents.indexOf(ref as never), 1); }
	}
	const dropdowns: DropdownComponent[] = [];
	class DropdownComponent {
		selectEl: Element;
		change: (value: string) => unknown = () => {};
		constructor(parent: Element) {
			this.selectEl = parent.createEl("select");
			dropdowns.push(this);
		}
		addOption(value: string, label: string) {
			this.selectEl.createEl("option", { text: label, attr: { value } });
			return this;
		}
		addOptions(options: Record<string, string>) {
			for (const [value, label] of Object.entries(options)) this.addOption(value, label);
			return this;
		}
		setValue(value: string) { this.selectEl.value = value; return this; }
		setDisabled(disabled: boolean) { this.selectEl.attrs.disabled = String(disabled); return this; }
		onChange(callback: (value: string) => unknown) { this.change = callback; return this; }
	}
	const toggles: ToggleComponent[] = [];
	class ToggleComponent {
		toggleEl: Element;
		value = false;
		change: (value: boolean) => unknown = () => {};
		constructor(parent: Element) { this.toggleEl = parent.createEl("input"); toggles.push(this); }
		setValue(value: boolean) { this.value = value; return this; }
		setTooltip() { return this; }
		setDisabled() { return this; }
		onChange(callback: (value: boolean) => unknown) { this.change = callback; return this; }
	}
	class SliderComponent {
		sliderEl: Element;
		constructor(parent: Element) { this.sliderEl = parent.createEl("input"); }
		setLimits() { return this; }
		setValue() { return this; }
		setInstant() { return this; }
		setDynamicTooltip() { return this; }
		setDisabled() { return this; }
		onChange() { return this; }
	}
	class Setting {
		settingEl: Element;
		constructor(parent: Element) {
			this.settingEl = parent.createDiv({ cls: "setting-item" });
		}
		setName(name: string) {
			this.settingEl.createDiv({ cls: "setting-item-name", text: name });
			return this;
		}
		setDesc(desc: string) {
			this.settingEl.createDiv({ cls: "setting-item-description", text: desc });
			return this;
		}
		setDisabled() { return this; }
		addToggle(cb: (toggle: ToggleComponent) => void) {
			cb(new ToggleComponent(this.settingEl));
			return this;
		}
		addSlider(cb: (slider: SliderComponent) => void) {
			cb(new SliderComponent(this.settingEl));
			return this;
		}
		addButton(cb: (button: {
			setButtonText(t: string): unknown;
			setTooltip(t: string): unknown;
			setDisabled(d: boolean): unknown;
			onClick(fn: () => unknown): unknown;
		}) => void) {
			const el = this.settingEl.createEl("button");
			const api = {
				setButtonText(t: string) { el.textContent = t; return api; },
				setTooltip(t: string) { el.attrs.title = t; return api; },
				setDisabled(d: boolean) { el.disabled = d; return api; },
				setCta() { return api; },
				setWarning() { return api; },
				onClick(fn: () => unknown) { el.addEventListener("click", fn); return api; },
			};
			cb(api);
			return this;
		}
	}
	const menus: Array<{ items: Array<{ title: string; onClick?: () => unknown }> }> = [];
	class Menu {
		items: Array<{ title: string; onClick?: () => unknown }> = [];
		constructor() { menus.push(this); }
		addItem(cb: (item: { setTitle(t: string): unknown; setIcon(i: string): unknown; onClick(fn: () => unknown): unknown }) => void) {
			const entry: { title: string; onClick?: () => unknown } = { title: "" };
			const api = {
				setTitle(t: string) { entry.title = t; return api; },
				setIcon() { return api; },
				setChecked() { return api; },
				setDisabled() { return api; },
				onClick(fn: () => unknown) { entry.onClick = fn; return api; },
			};
			cb(api);
			this.items.push(entry);
			return this;
		}
		addSeparator() { return this; }
		showAtMouseEvent() {}
	}
	const modals: Modal[] = [];
	class Modal {
		modalEl = new Element();
		titleEl = this.modalEl.createDiv();
		contentEl = this.modalEl.createDiv();
		constructor(public app: unknown) {}
		onOpen() {}
		onClose() {}
		open() { modals.push(this); this.onOpen(); }
		close() { modals.splice(modals.indexOf(this), 1); this.onClose(); }
	}
	/** Lists every option; a test calls the click of one. */
	class FuzzySuggestModal extends Modal {
		getItems(): unknown[] { return []; }
		setPlaceholder() {}
		renderSuggestion(match: { item: unknown }, el: Element) { el.setText((this as unknown as { getItemText(item: unknown): string }).getItemText(match.item)); }
		open() {
			super.open();
			for (const item of this.getItems()) {
				const el = this.contentEl.createDiv({ cls: "suggestion-item" });
				this.renderSuggestion({ item }, el);
				el.addEventListener("click", () => {
					this.close();
					(this as unknown as { onChooseItem(item: unknown): void }).onChooseItem(item);
				});
			}
		}
	}
	const notices: string[] = [];
	class Notice { constructor(text: string) { notices.push(text); } hide() {} }
	return {
		Element, ItemView, DropdownComponent, ToggleComponent, SliderComponent, Setting, Menu, Modal, FuzzySuggestModal, Notice,
		menus, dropdowns, toggles, modals, notices, app, vaultEvents, FileSystemAdapter,
	};
});

vi.mock("obsidian", () => ({
	ItemView: host.ItemView,
	DropdownComponent: host.DropdownComponent,
	ToggleComponent: host.ToggleComponent,
	Menu: host.Menu,
	Setting: host.Setting,
	SliderComponent: host.SliderComponent,
	FileSystemAdapter: host.FileSystemAdapter,
	TFile: class {},
	TFolder: class {},
	FuzzySuggestModal: host.FuzzySuggestModal,
	Notice: host.Notice,
	Modal: host.Modal,
	setIcon() {},
	normalizePath: (path: string) => path,
}));

import type { GraphNode } from "../src/views/graph-layout";
import { GraphView, openGraph } from "../src/views/graph";
import { subjectCircle } from "../src/views/graph-map";
import { InspectorView } from "../src/views/inspector";
import { StartView, type StartDeps } from "../src/views/start";
import { parseSharedSettings, type SharedSettings, type SharePayload } from "../src/shared-model";
import { SharedMaterials, type SharedDeps } from "../src/views/shared";
import { put } from "./support";

const semester = "2026-2027/winter";
const progress = { rated_items: 0, unrated_items: 0, completed_weight: 0, total_weight: 0, percent: null, bar: "" };
function snapshot(code: string): ListItemsResult {
	return {
		subject: { code, title: code, folder: `/vault/${code}`, manifest: `/vault/${code}/${code}.toml` },
		sections: [], items: [], untracked: [], progress,
	};
}
const subjects = ["IAL", "IFJ"].map(code => ({
	code, title: code, folder: `/vault/${code}`, manifest: `/vault/${code}/${code}.toml`, moodle_source_id: null, progress,
})) satisfies Subject[];

beforeEach(() => {
	host.dropdowns.length = 0;
	host.menus.length = 0;
	host.toggles.length = 0;
	host.modals.length = 0;
	host.notices.length = 0;
	host.vaultEvents.length = 0;
	host.app.workspace.requestSaveLayout.mockClear();
	host.app.workspace.getLeaf.mockReset();
	host.app.workspace.revealLeaf.mockClear();
	host.app.viewRegistry.getViewCreatorByType.mockReset();
	vi.stubGlobal("document", { createElementNS: (_namespace: string, tag: string) => new host.Element(tag) });
	vi.stubGlobal("window", {
		setTimeout: globalThis.setTimeout.bind(globalThis),
		clearTimeout: globalThis.clearTimeout.bind(globalThis),
		addEventListener() {},
		removeEventListener() {},
	});
	vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => vi.unstubAllGlobals());

it("loads subject choices and switches the graph's data and saved state", async () => {
	const listItems = vi.fn(async (_semester: string, code: string) => snapshot(code));
	const listSubjects = vi.fn(async () => subjects);
	const subjectChanged = vi.fn();
	const graph = new GraphView({} as WorkspaceLeaf, {
		backend: () => ({ listItems, listSubjects }) as unknown as Backend,
		context: () => ({ semester, subject: "IAL" }),
		onSelect() {},
		onSubjectChange: subjectChanged,
	});
	await graph.onOpen();
	const root = graph.contentEl as unknown as InstanceType<typeof host.Element>;
	const chip = (code: string) => root.all().find((el) => el.hasClass("fit-graph-type-chip") && (el.textContent === code || el.children.some((c) => c.textContent === code)))!;
	const pressed = () => ["IAL", "IFJ", "All"].map((code) => chip(code).attrs["aria-pressed"]);
	expect(pressed()).toEqual(["true", "false", "false"]);
	chip("IFJ").events.get("contextmenu")!({});
	await host.menus.at(-1)!.items.find((i) => i.title === "Show only IFJ")!.onClick!();
	await vi.waitFor(() => expect(graph.getState()).toEqual({ semester, subject: "IFJ" }));
	await vi.waitFor(() => expect(pressed()).toEqual(["false", "true", "false"]));
	expect(listItems).toHaveBeenLastCalledWith(semester, "IFJ");
	const labels = () => root.all().filter(element => element.attrs.class === "fit-graph-hub-text").map(label => label.textContent);
	await vi.waitFor(() => expect(labels()).toEqual(["IFJ"]));
	expect(subjectChanged).toHaveBeenCalledTimes(2);
	expect(host.app.workspace.requestSaveLayout).toHaveBeenCalled();
	chip("All").events.get("click")!();
	await vi.waitFor(() => expect(pressed()).toEqual(["true", "true", "true"]));
	await vi.waitFor(() => expect(labels()).toEqual(["IAL", "IFJ"]));

	root.all().find((el) => el.attrs["aria-label"] === "More options")!.events.get("click")!({});
	expect(host.menus.at(-1)!.items.map((i) => i.title)).toEqual(["Freeze layout", "Arrange again", "Display settings", "Legend and controls"]);
	// Obsidian's tooltips throw on SVG elements that have an aria-label.
	const svg = root.all().find((el) => el.tag === "svg")!;
	expect(svg.all().filter((el) => el.attrs["aria-label"] !== undefined)).toEqual([]);

	const popover = () => root.all().filter((el) => el.hasClass("fit-graph-popover")).length;
	host.menus.at(-1)!.items.find((i) => i.title === "Legend and controls")!.onClick!();
	expect(popover()).toBe(1);
	root.events.get("keydown")!({ key: "Escape" });
	expect(popover()).toBe(0);

	const zoom = (name: string) => { for (let i = 0; i < 20; i++) root.all().find((el) => el.attrs["aria-label"] === name)!.events.get("click")!(); };
	zoom("Zoom out");
	expect(svg.hasClass("is-far")).toBe(true);
	zoom("Zoom in");
	expect(svg.hasClass("is-far")).toBe(false);
	await graph.onClose();
});

it("opens the inspector's subject graph with its semester and subject code", async () => {
	const openGraph = vi.fn();
	const inspector = new InspectorView({} as WorkspaceLeaf, {
		backend: () => ({ listItems: async () => snapshot("IFJ") }) as unknown as Backend,
		openGraph,
	});
	await inspector.setSelection({ semester, subject: "IFJ", section: "section", address: "item" });
	const root = inspector.contentEl as unknown as InstanceType<typeof host.Element>;
	const button = root.all().find(element => element.attrs["aria-label"] === "Open IFJ on the study map");
	expect(button).toBeDefined();
	await button?.events.get("click")?.();
	expect(openGraph).toHaveBeenCalledWith(semester, "IFJ");
});

it("switches between Details and the place for the assistant, and a selection brings Details back", async () => {
	const inspector = new InspectorView({} as WorkspaceLeaf, {
		backend: () => ({ listItems: async () => snapshot("IFJ") }) as unknown as Backend,
	});
	const root = inspector.contentEl as unknown as InstanceType<typeof host.Element>;
	const tab = (text: string) => root.all().find((el) => el.attrs.role === "tab" && el.textContent === text)!;
	const selected = () => root.all().filter((el) => el.attrs["aria-selected"] === "true").map((el) => el.textContent);
	await inspector.setSelection(null);
	expect(selected()).toEqual(["Details"]);
	await tab("Assistant").events.get("click")!();
	expect(selected()).toEqual(["Assistant"]);
	expect(root.all().some((el) => el.textContent === "The AI chat will be here in a later version.")).toBe(true);
	expect(root.all().some((el) => el.tag === "input" || el.tag === "textarea")).toBe(false);
	expect(inspector.getState()).toEqual({ tab: "assistant" });
	await inspector.setSelection({ semester, subject: "IFJ", section: "section", address: "item" });
	expect(selected()).toEqual(["Details"]);
});

describe("home", () => {
	type Dom = InstanceType<typeof host.Element>;
	const home = (backend: object, more: Partial<StartDeps> = {}): { view: StartView; root: Dom; button(text: string): Dom | undefined } => {
		const view = new StartView({} as WorkspaceLeaf, {
			backend: () => ({ listSemesters: async () => [semester], separateCodes: () => [], ...backend }),
			workspaceRoot: () => "/vault", vaultBasePath: () => "/vault", semester: () => semester, rememberDevice: () => true, onImported: () => {},
			moodle: { state: "disconnected", message: "", subscribe: () => () => {} },
			...more,
		} as unknown as StartDeps);
		const root = view.contentEl as unknown as Dom;
		return { view, root, button: (text) => root.all().find((el) => el.tag === "button" && el.all().some((part) => part.textContent === text)) };
	};

	it("lists the subjects, opens one or all of them on the map, and keeps the forms closed until they are asked for", async () => {
		const [openMap, openCourse] = [vi.fn(), vi.fn()];
		const probeStartPage = vi.fn(async () => ({ structured: false, requires_auth: false, semesters: [] }));
		const { view, button } = home({ listSubjects: async () => subjects, probeStartPage }, { openMap, openCourse });
		await view.onOpen();
		await button("IFJ")!.events.get("click")!();
		expect(openCourse).toHaveBeenCalledWith({ semester, code: "IFJ" });
		await button("Study map")!.events.get("click")!();
		expect(openMap).toHaveBeenCalledWith(semester, subjects.map(({ code }) => code));

		expect(button("Choose folder")).toBeUndefined();
		expect(probeStartPage).not.toHaveBeenCalled();
		await button("Add material")!.events.get("click")!();
		expect(button("Choose folder")).toBeDefined();
		expect(button("Add material")!.attrs["aria-expanded"]).toBe("true");
		await vi.waitFor(() => expect(probeStartPage).toHaveBeenCalledTimes(1));
	});

	it("shows a running import while the forms are closed", async () => {
		const { view, root, button } = home({ listSubjects: async () => subjects, importSaved: () => ({ done: new Promise(() => {}), cancel() {} }) });
		await view.onOpen();
		void view.startSavedImport("/tmp/page.html", "IFJ-Compilers");
		expect(button("Choose folder")).toBeUndefined();
		expect(button("Cancel import")).toBeDefined();
		expect(root.all().some((el) => el.attrs.role === "progressbar")).toBe(true);
	});

	it("offers the forms at once in an empty semester", async () => {
		const { view, button } = home({ listSubjects: async () => [], probeStartPage: async () => ({ structured: false, requires_auth: false, semesters: [] }) }, { openMap: vi.fn() });
		await view.onOpen();
		expect(button("Choose folder")).toBeDefined();
		expect(button("Study map")!.disabled).toBe(true);
	});

	it("says why the subjects cannot be read, and Refresh reads them again", async () => {
		const listSubjects = vi.fn(async () => subjects).mockRejectedValueOnce(new Error("broken list"));
		const { view, root, button } = home({ listSubjects });
		await view.onOpen();
		expect(root.all().some((el) => el.textContent === "broken list")).toBe(true);
		await button("Refresh")!.events.get("click")!();
		await vi.waitFor(() => expect(button("IFJ")).toBeDefined());
		expect(root.all().some((el) => el.textContent === "broken list")).toBe(false);
	});
});

it("opens the map with one subject, and changes the map that is open already", async () => {
	const setViewState = vi.fn(async () => {});
	const revealLeaf = vi.fn(async () => {});
	const leaf = { setViewState };
	const plugin = { app: { workspace: { getLeavesOfType: () => [], getLeaf: () => leaf, revealLeaf } } } as unknown as FitTrackerPlugin;
	await openGraph(plugin, { semester, subject: "IFJ" });
	expect(setViewState).toHaveBeenCalledWith({ type: "fit-tracker-graph", active: true, state: { semester, subject: "IFJ" } });
	expect(revealLeaf).toHaveBeenCalledWith(leaf);

	const view = new GraphView({} as WorkspaceLeaf, { backend: () => ({}), context: () => null } as never);
	const several = vi.spyOn(view, "setMultiSubjects").mockResolvedValue();
	plugin.app.workspace.getLeavesOfType = () => [{ view }] as never;
	const all = { label: semester, semesters: [semester], subjects: ["IAL", "IFJ"].map((subject) => ({ semester, subject })) };
	await openGraph(plugin, all);
	expect(several).toHaveBeenCalledWith(all);
	expect(setViewState).toHaveBeenCalledTimes(1);
});

it("opens graph links via openUrl on Ctrl/Cmd-click, middle-click, context menu, and double-click of noteless items", async () => {
	const data: ListItemsResult = {
		...snapshot("IAL"),
		sections: [{ id: "crawled", title: "Crawled", path: ".", source_url: "https://moodle.vut.cz/course/view.php?id=10" }],
		items: [
			{
				id: "item-1",
				address: "item-1",
				number: "1",
				section: "crawled",
				kind: "note",
				title: "Lecture page",
				path: null,
				status: "TRACKED",
				rating: null,
				done: false,
				state: "not done",
				progress: null,
				source_url: "https://moodle.vut.cz/mod/page/view.php?id=101",
				node_type: "web",
				parent: null,
				attachments: [],
				subtasks: [],
			},
		],
		links: [
			{
				id: "link-1",
				url: "https://www.fit.vut.cz/study/course/IAL/public/",
				title: "Course web",
				type: "web",
				parent: "item-1",
				reason: "depth",
			},
		],
	};
	const openUrl = vi.fn();
	const onSelect = vi.fn();
	const graph = new GraphView({} as WorkspaceLeaf, {
		backend: () => ({ listItems: async () => data, listSubjects: async () => subjects }) as unknown as Backend,
		context: () => ({ semester, subject: "IAL" }),
		onSelect,
		openUrl,
	});
	await graph.onOpen();
	const root = graph.contentEl as unknown as InstanceType<typeof host.Element>;
	const itemNode = root.all().find((el) => (el.attrs.class ?? "").includes("is-item"))!;
	const extNode = root.all().find((el) => (el.attrs.class ?? "").includes("is-external"))!;
	expect(itemNode).toBeDefined();
	expect(extNode).toBeDefined();

	// Ctrl-click on a gray link opens it directly without selecting/importing.
	extNode.events.get("click")?.({ ctrlKey: true, preventDefault() {} });
	expect(openUrl).toHaveBeenLastCalledWith("https://www.fit.vut.cz/study/course/IAL/public/");
	expect(onSelect).not.toHaveBeenCalled();

	// Middle-click on an item opens its source URL.
	itemNode.events.get("auxclick")?.({ button: 1, preventDefault() {} });
	expect(openUrl).toHaveBeenLastCalledWith("https://moodle.vut.cz/mod/page/view.php?id=101");

	// Double-clicking an item with no local note opens its source URL.
	await itemNode.events.get("dblclick")?.();
	expect(openUrl).toHaveBeenCalledTimes(3);

	// Context menu "Open in browser" on a gray link delegates to openUrl.
	extNode.events.get("contextmenu")?.({ preventDefault() {} });
	const openBrowserItem = host.menus.at(-1)?.items.find((i) => i.title === "Open in browser");
	expect(openBrowserItem).toBeDefined();
	openBrowserItem?.onClick?.();
	expect(openUrl).toHaveBeenCalledTimes(4);
	expect(openUrl).toHaveBeenLastCalledWith("https://www.fit.vut.cz/study/course/IAL/public/");

	await graph.onClose();
});

it("defaults graph link opening to Obsidian's Web Viewer when openUrl is not overridden", async () => {
	const data: ListItemsResult = {
		...snapshot("IAL"),
		sections: [{ id: "crawled", title: "Crawled", path: ".", source_url: null }],
		items: [],
		links: [
			{
				id: "link-1",
				url: "https://moodle.vut.cz/mod/resource/view.php?id=55",
				title: "Slides",
				type: "doc",
				parent: null,
				reason: "depth",
			},
		],
	};
	const setViewState = vi.fn(async () => {});
	const fakeLeaf = { view: { getViewType: () => "webviewer" }, setViewState, detach: vi.fn() };
	host.app.viewRegistry.getViewCreatorByType.mockImplementation((type: string) => (type === "webviewer" ? () => {} : undefined));
	host.app.workspace.getLeaf.mockReturnValue(fakeLeaf);

	const graph = new GraphView({} as WorkspaceLeaf, {
		backend: () => ({ listItems: async () => data, listSubjects: async () => subjects }) as unknown as Backend,
		context: () => ({ semester, subject: "IAL" }),
		onSelect() {},
	});
	await graph.onOpen();
	const root = graph.contentEl as unknown as InstanceType<typeof host.Element>;
	const extNode = root.all().find((el) => (el.attrs.class ?? "").includes("is-external"))!;
	extNode.events.get("click")?.({ metaKey: true, preventDefault() {} });
	await Promise.resolve();
	await Promise.resolve();

	expect(host.app.workspace.getLeaf).toHaveBeenCalledWith("tab");
	expect(setViewState).toHaveBeenCalledWith({
		type: "webviewer",
		state: { url: "https://moodle.vut.cz/mod/resource/view.php?id=55", navigate: true },
		active: true,
	});
	expect(host.app.workspace.revealLeaf).toHaveBeenCalledWith(fakeLeaf);
	await graph.onClose();
});

it("opens inspector link and source URL buttons via openUrl", async () => {
	const data: ListItemsResult = {
		...snapshot("IAL"),
		sections: [{ id: "s1", title: "Lectures", path: "Lectures", source_url: null }],
		items: [
			{
				id: "item-1",
				address: "item-1",
				number: "1",
				section: "s1",
				kind: "note",
				title: "Trees",
				path: "Lectures/Trees.md",
				status: "TRACKED",
				rating: null,
				done: false,
				state: "not done",
				progress: null,
				source_url: "https://moodle.vut.cz/mod/page/view.php?id=77",
				attachments: [],
				subtasks: [],
			},
		],
		links: [
			{
				id: "link-1",
				url: "https://www.fit.vut.cz/study/course/IAL/",
				title: "IAL Web",
				type: "web",
				parent: "item-1",
				reason: "depth",
			},
		],
	};
	const openUrl = vi.fn();
	const inspector = new InspectorView({} as WorkspaceLeaf, {
		backend: () => ({ listItems: async () => data }) as unknown as Backend,
		openUrl,
	});

	await inspector.setSelection({ semester, subject: "IAL", section: "s1", address: "item-1" });
	let root = inspector.contentEl as unknown as InstanceType<typeof host.Element>;
	const sourceBtn = root.all().find((el) => el.tag === "button" && el.textContent.startsWith("Open source URL"));
	expect(sourceBtn).toBeDefined();
	sourceBtn?.events.get("click")?.();
	expect(openUrl).toHaveBeenLastCalledWith("https://moodle.vut.cz/mod/page/view.php?id=77");

	await inspector.setSelection({
		kind: "link",
		semester,
		subject: "IAL",
		linkId: "link-1",
		url: "https://www.fit.vut.cz/study/course/IAL/",
		title: "IAL Web",
	});
	root = inspector.contentEl as unknown as InstanceType<typeof host.Element>;
	const browserBtn = root.all().find((el) => el.tag === "button" && el.textContent.startsWith("Open in browser"));
	expect(browserBtn).toBeDefined();
	browserBtn?.events.get("click")?.();
	expect(openUrl).toHaveBeenLastCalledWith("https://www.fit.vut.cz/study/course/IAL/");
});

it("colors any graph node, inherits color to uncolored children, preserves child overrides, and supports reset buttons", async () => {
	const data: ListItemsResult = {
		...snapshot("IAL"),
		sections: [
			{ id: "s1", title: "Lectures", path: "Lectures", source_url: null },
			{ id: "s2", title: "Labs", path: "Labs", source_url: null },
		],
		items: [
			{
				id: "item-1",
				address: "item-1",
				number: "1",
				section: "s1",
				kind: "note",
				title: "Trees",
				path: "Lectures/Trees.md",
				status: "TRACKED",
				rating: 3,
				done: false,
				state: "not done",
				progress: null,
				source_url: null,
				node_type: "web",
				parent: null,
				attachments: [],
				subtasks: [],
			},
			{
				id: "item-2",
				address: "item-2",
				number: "2",
				section: "s1",
				kind: "note",
				title: "Heaps",
				path: "Lectures/Heaps.md",
				status: "TRACKED",
				rating: 4,
				done: false,
				state: "not done",
				progress: null,
				source_url: null,
				node_type: "doc",
				parent: "item-1",
				attachments: [],
				subtasks: [],
			},
			{
				id: "item-3",
				address: "item-3",
				number: "3",
				section: "s2",
				kind: "note",
				title: "Lab 1",
				path: "Labs/Lab1.md",
				status: "TRACKED",
				rating: null,
				done: false,
				state: "not done",
				progress: null,
				source_url: null,
				node_type: "code",
				parent: null,
				attachments: [],
				subtasks: [],
			},
		],
		links: [
			{
				id: "link-1",
				url: "https://www.fit.vut.cz/study/course/IAL/",
				title: "Course web",
				type: "web",
				parent: "item-1",
				reason: "depth",
			},
		],
	};

	const savedConfigs: Array<Record<string, string>> = [];
	const graph = new GraphView({} as WorkspaceLeaf, {
		backend: () => ({ listItems: async () => data, listSubjects: async () => subjects }) as unknown as Backend,
		context: () => ({ semester, subject: "IAL" }),
		onSelect() {},
		graphConfig: {
			load: async () => ({
				showAttachments: false,
				showShared: false,
				autoCollapseGroups: false,
				maxVisibleNodes: 80,
				hiddenTypes: [],
				nodeColors: {},
				textFadeMultiplier: 0,
				maxTextWidth: 140,
				nodeSizeMultiplier: 1,
				lineSizeMultiplier: 1,
				centerStrength: 0.5,
				repelStrength: 10,
				groupRepelStrength: 1.2,
				linkStrength: 1,
				linkDistance: 250,
			}),
			save: async (cfg) => {
				savedConfigs.push({ ...cfg.nodeColors });
			},
			reset: async () => ({
				showAttachments: false,
				showShared: false,
				autoCollapseGroups: false,
				maxVisibleNodes: 80,
				hiddenTypes: [],
				nodeColors: {},
				textFadeMultiplier: 0,
				maxTextWidth: 140,
				nodeSizeMultiplier: 1,
				lineSizeMultiplier: 1,
				centerStrength: 0.5,
				repelStrength: 10,
				groupRepelStrength: 1.2,
				linkStrength: 1,
				linkDistance: 250,
			}),
		},
	});
	await graph.onOpen();

	const root = graph.contentEl as unknown as InstanceType<typeof host.Element>;
	const findNode = (label: string) =>
		root.all().find((el) => el.hasClass("fit-graph-node") && el.all().some((c) => c.textContent === label))!;

	const s1Node = findNode("Lectures");
	const s2Node = findNode("Labs");
	const item1Node = findNode("Trees");
	const item2Node = findNode("Heaps");
	const link1Node = findNode("Course web");
	expect(s1Node).toBeDefined();
	expect(item1Node).toBeDefined();
	expect(item2Node).toBeDefined();
	expect(link1Node).toBeDefined();

	// 1. Color child item-2 explicitly Red first.
	item2Node.events.get("contextmenu")?.({ preventDefault() {} });
	host.menus.at(-1)?.items.find((i) => i.title === "Set color…")?.onClick?.();
	const redSwatch = root.all().find((el) => el.attrs["aria-label"] === "Red")!;
	expect(redSwatch).toBeDefined();
	redSwatch.events.get("click")?.();
	expect(item2Node.hasClass("has-custom-color")).toBe(true);
	expect(item2Node.hasClass("is-inherited-color")).toBe(false);
	expect(item2Node.styleProps["--fit-node-color"]).toBe("#e05252");

	// 2. Color parent section s1 Blue: uncolored children (item1, link1) inherit Blue, while item2 keeps its own Red!
	s1Node.events.get("contextmenu")?.({ preventDefault() {} });
	host.menus.at(-1)?.items.find((i) => i.title === "Set color…")?.onClick?.();
	const blueSwatch = root.all().find((el) => el.attrs["aria-label"] === "Blue")!;
	blueSwatch.events.get("click")?.();

	expect(s1Node.styleProps["--fit-node-color"]).toBe("#4d82e8");
	expect(s1Node.hasClass("is-inherited-color")).toBe(false);
	expect(item1Node.styleProps["--fit-node-color"]).toBe("#4d82e8");
	expect(item1Node.hasClass("is-inherited-color")).toBe(true);
	expect(link1Node.styleProps["--fit-node-color"]).toBe("#4d82e8");
	expect(link1Node.hasClass("is-inherited-color")).toBe(true);
	// Explicitly colored child keeps its own Red.
	expect(item2Node.styleProps["--fit-node-color"]).toBe("#e05252");
	expect(item2Node.hasClass("is-inherited-color")).toBe(false);
	// Unrelated sibling section stays uncolored.
	expect(s2Node.hasClass("has-custom-color")).toBe(false);

	// 3. Reset s1 via popover Reset button -> shows (+2 children) for item1 & link1, resets s1 + item1 + link1, keeps item2 Red!
	s1Node.events.get("contextmenu")?.({ preventDefault() {} });
	expect(host.menus.at(-1)?.items.find((i) => i.title === "Reset color (+2 children)")).toBeDefined();
	host.menus.at(-1)?.items.find((i) => i.title === "Change color…")?.onClick?.();
	const resetS1Btn = root.all().find((el) => el.attrs["aria-label"] === "Reset node color")!;
	expect(resetS1Btn).toBeDefined();
	expect(resetS1Btn.disabled).toBe(false);
	expect(resetS1Btn.all().some((el) => el.textContent === "Reset (+2 children)")).toBe(true);
	resetS1Btn.events.get("click")?.();

	expect(s1Node.hasClass("has-custom-color")).toBe(false);
	expect(item1Node.hasClass("has-custom-color")).toBe(false);
	expect(link1Node.hasClass("has-custom-color")).toBe(false);
	expect(s1Node.styleProps["--fit-node-color"]).toBeUndefined();
	// item2 had its own Red, so resetting s1 leaves item2 untouched!
	expect(item2Node.styleProps["--fit-node-color"]).toBe("#e05252");

	// 4. Color course hub Green -> uncolored nodes (s1, s2, item1, link1) inherit Green; item2 still keeps Red.
	const courseNode = findNode("IAL");
	courseNode.events.get("contextmenu")?.({ preventDefault() {} });
	host.menus.at(-1)?.items.find((i) => i.title === "Set color…")?.onClick?.();
	root.all().find((el) => el.attrs["aria-label"] === "Green")?.events.get("click")?.();
	expect(courseNode.styleProps["--fit-node-color"]).toBe("#4caf6e");
	expect(s1Node.styleProps["--fit-node-color"]).toBe("#4caf6e");
	expect(item1Node.styleProps["--fit-node-color"]).toBe("#4caf6e");
	expect(link1Node.styleProps["--fit-node-color"]).toBe("#4caf6e");
	expect(s2Node.styleProps["--fit-node-color"]).toBe("#4caf6e");
	expect(item2Node.styleProps["--fit-node-color"]).toBe("#e05252");

	// 5. Right-click s1 (which INHERITED Green) -> Reset color (+2 children) resets s1 + item1 + link1 to default, keeping course/s2 Green and item2 Red!
	s1Node.events.get("contextmenu")?.({ preventDefault() {} });
	const resetInherited = host.menus.at(-1)?.items.find((i) => i.title === "Reset color (+2 children)");
	expect(resetInherited).toBeDefined();
	resetInherited?.onClick?.();
	expect(s1Node.hasClass("has-custom-color")).toBe(false);
	expect(item1Node.hasClass("has-custom-color")).toBe(false);
	expect(link1Node.hasClass("has-custom-color")).toBe(false);
	expect(courseNode.styleProps["--fit-node-color"]).toBe("#4caf6e");
	expect(s2Node.styleProps["--fit-node-color"]).toBe("#4caf6e");
	expect(item2Node.styleProps["--fit-node-color"]).toBe("#e05252");

	// 6. Open popover on detached s1 -> "Use parent color" restores Green inheritance to s1, item1, link1.
	s1Node.events.get("contextmenu")?.({ preventDefault() {} });
	host.menus.at(-1)?.items.find((i) => i.title === "Set color…")?.onClick?.();
	const inheritBtn = root.all().find((el) => el.attrs["aria-label"] === "Use parent color")!;
	expect(inheritBtn).toBeDefined();
	inheritBtn.events.get("click")?.();
	expect(s1Node.styleProps["--fit-node-color"]).toBe("#4caf6e");
	expect(item1Node.styleProps["--fit-node-color"]).toBe("#4caf6e");
	expect(link1Node.styleProps["--fit-node-color"]).toBe("#4caf6e");

	// 7. Graph Settings -> Reset colors clears everything in the graph (including item2 & course).
	root.all().find((el) => el.attrs["aria-label"] === "More options")!.events.get("click")?.({});
	host.menus.at(-1)!.items.find((i) => i.title === "Display settings")!.onClick!();
	const resetAllInGraphBtn = root.all().find((el) => el.tag === "button" && el.textContent.startsWith("Reset colors"))!;
	expect(resetAllInGraphBtn).toBeDefined();
	expect(resetAllInGraphBtn.disabled).toBe(false);
	resetAllInGraphBtn.events.get("click")?.();
	expect(courseNode.hasClass("has-custom-color")).toBe(false);
	expect(s1Node.hasClass("has-custom-color")).toBe(false);
	expect(s2Node.hasClass("has-custom-color")).toBe(false);
	expect(item2Node.hasClass("has-custom-color")).toBe(false);

	// Closing flushes pending debounced save.
	await graph.onClose();
	expect(savedConfigs.at(-1)).toEqual({});
});

describe("shared materials", () => {
	type Dom = InstanceType<typeof host.Element>;
	const address = "ISS/Nextcloud";
	const link = "https://nextcloud.fit.vutbr.cz/s/SecretToken123";
	const synced: NextcloudSyncResult = {
		manifest: null, folder: "", added: [], updated: [], copied: [], removed_on_server: [], skipped: [], failed: [],
	};
	let root: string;
	let backend: Backend;
	let folder: string;
	let settings: SharedSettings;
	let shared: SharedMaterials;
	let view: StartView;
	let secrets: Map<string, string>;
	const openSettings = vi.fn();
	const showSubjects = vi.fn();

	const shareFolders = [{ name: "iss", size: 486e6 }, ...Array.from({ length: 100 }, (_, i) => ({ name: `x${i}`, size: 1 }))];

	/** What a sync does after its downloads: the files are listed in the shared list. */
	async function listFiles(files: Record<string, string>): Promise<void> {
		for (const [path, text] of Object.entries(files)) await put(folder, path, text);
		await backend.adoptApply({ semester, folder: relative(root, folder), code: "ISS", title: "Shared materials", baseSha256: "none" });
	}
	const button = (parent: unknown, text: string): Dom | undefined =>
		(parent as Dom).all().find((el) => el.tag === "button" && (el.textContent === text || el.attrs["aria-label"] === text));
	const texts = (parent: unknown): string => (parent as Dom).all().map((el) => el.textContent).filter(Boolean).join(" | ");

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "fit-tracker-shared-"));
		backend = new Backend({ root, script: "" });
		folder = join(dirname((await backend.createSubject(semester, "ISS", "Signals")).manifest), "Nextcloud");
		settings = { enabled: true, secret: "fit-share", separate: false, subjects: {} };
		vi.spyOn(backend, "nextcloudCheck").mockResolvedValue({
			folders: shareFolders, subjects: [{ code: "ISS", folders: ["iss"], synced: false, changed: true }],
		});
		vi.spyOn(backend, "nextcloudSubject").mockResolvedValue({
			folder: "iss", folders: [{ name: "1_lectures", size: 225e6 }, { name: "5_notes", size: 260e6 }], loose: 1e6, recordings: 8.1e9, free: 212e9,
		});
		secrets = new Map([["fit-share", link]]);
		const app = { secretStorage: { getSecret: (id: string) => secrets.get(id) ?? null, setSecret: (id: string, value: string) => void secrets.set(id, value) } };
		shared = new SharedMaterials(app as never, {
			backend: () => backend,
			settings: () => settings,
			saveSettings: async () => {},
			openSettings,
			showSubjects,
			openGraph: () => {},
			changed: () => view.sharedChanged(),
			synced: () => view.refresh(),
			move: async (from, to) => {
				await mkdir(dirname(to), { recursive: true });
				await rename(from, to);
			},
		});
		view = new StartView({} as WorkspaceLeaf, {
			backend: () => backend, shared, workspaceRoot: () => root, vaultBasePath: () => root, semester: () => semester,
			rememberDevice: () => true, onImported: () => {}, openSettings,
			moodle: { state: "disconnected", message: "", subscribe: () => () => {} },
		} as unknown as StartDeps);
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		await rm(root, { recursive: true, force: true });
	});

	it("asks for folders the first time, syncs with them, and closing the dialog leaves the subject off", async () => {
		const sync = vi.spyOn(backend, "nextcloudSync").mockImplementation((_share, _semester, _code, onEvent) => {
			onEvent({ v: 1, event: "file", done: 1, total: 2, source_id: "a", title: "a", outcome: "downloaded", code: null, message: null } as never);
			return { done: listFiles({ "1_lectures/a.md": "a" }).then(() => ({ result: { ...synced, added: ["1_lectures/a.md"] }, warnings: [] })), cancel() {} };
		});
		await view.refresh();
		await shared.check(semester);
		host.toggles.at(-1)!.change(true);
		await vi.waitFor(() => expect(texts(host.modals[0]!.modalEl)).toContain("Selected: up to 486 MB. Free disk space: 212 GB."));
		expect(texts(host.modals[0]!.modalEl)).toContain("Files outside folders | 1 MB, always included");
		host.modals[0]!.close();
		expect(settings.subjects).toEqual({});

		host.toggles.at(-1)!.change(true);
		await vi.waitFor(() => expect(button(host.modals[0]!.modalEl, "Download")).toBeDefined());
		const [, notes, recordings] = host.toggles.slice(-3);
		expect([notes!.value, recordings!.value]).toEqual([true, false]);
		notes!.change(false);
		expect(texts(host.modals[0]!.modalEl)).toContain("up to 226 MB");
		button(host.modals[0]!.modalEl, "Download")!.events.get("click")!();
		await vi.waitFor(() => expect(host.notices).toEqual(["ISS shared materials: 1 new"]));
		expect(settings.subjects).toEqual({ [`${semester}/ISS`]: { enabled: true, chosen: true, skip: ["5_notes"], recordings: false } });
		expect(sync.mock.calls[0]!.slice(0, 3)).toEqual([{ v: 1, share: link, skip: ["5_notes"], recordings: false, full: false }, semester, "ISS"]);

		// Turning it off and on again neither asks nor downloads.
		host.toggles.at(-1)!.change(false);
		host.toggles.at(-1)!.change(true);
		await vi.waitFor(() => expect(settings.subjects[`${semester}/ISS`]!.enabled).toBe(true));
		expect([sync.mock.calls.length, host.modals.length]).toEqual([1, 0]);
		expect(button(view.contentEl, "Open ISS shared materials graph")).toBeDefined();
		expect(texts(view.contentEl)).not.toContain("SecretToken123");
	});

	it("checks a new link once in a dialog, and saves it only when the user connects", async () => {
		settings = { enabled: false, secret: "", separate: false, subjects: {} };
		secrets.clear();
		await view.refresh();
		const pasted = ` ${link}?dir=/iss `;
		const cancelled = shared.connect(pasted, semester);
		await vi.waitFor(() => expect(texts(host.modals[0]!.modalEl)).toContain("The link works."));
		expect(texts(host.modals[0]!.modalEl)).not.toContain("SecretToken123");
		host.modals[0]!.close();
		expect(await cancelled).toBe(false);
		expect([settings.enabled, shared.connected(), secrets.size, showSubjects.mock.calls.length]).toEqual([false, false, 0, 0]);

		// With no subject chosen it only connects.
		const connected = shared.connect(pasted, semester);
		await vi.waitFor(() => expect(button(host.modals[0]!.modalEl, "Download")).toBeDefined());
		host.toggles.at(-1)!.change(false);
		button(host.modals[0]!.modalEl, "Connect")!.events.get("click")!();
		expect(await connected).toBe(true);
		expect(host.modals).toHaveLength(0);
		expect([...secrets.values()]).toEqual([link]);
		expect(settings).toEqual({ enabled: true, secret: expect.any(String), separate: false, subjects: {} });
		expect(JSON.stringify(settings)).not.toContain("SecretToken123");
		expect(showSubjects).toHaveBeenCalledTimes(1);

		// Neither the settings nor the panel asks the server again.
		expect(await shared.status(semester)).toContain("Connected, 101 folders.");
		await view.refresh();
		expect(button(view.contentEl, "Settings")).toBeUndefined();
		expect(backend.nextcloudCheck).toHaveBeenCalledTimes(2);

		settings.subjects[`${semester}/ISS`] = { enabled: true, chosen: true, skip: [], recordings: false };
		await shared.disconnect();
		expect([settings.enabled, shared.connected(), [...secrets.values()].join("")]).toEqual([false, false, ""]);
		expect(Object.keys(settings.subjects)).toEqual([`${semester}/ISS`]);
	});

	it("downloads the subjects chosen in the connect dialog one after another", async () => {
		settings = { enabled: false, secret: "", separate: false, subjects: { [`${semester}/IFJ`]: { enabled: true, chosen: true, skip: ["old"], recordings: false } } };
		for (const code of ["IAL", "IFJ"]) await backend.createSubject(semester, code, code);
		vi.mocked(backend.nextcloudCheck).mockResolvedValue({
			folders: ["ial", "ifj", "iss"].map((name) => ({ name, size: 1e8 })),
			subjects: ["IAL", "IDM", "IFJ", "ISS"].map((code) => ({ code, folders: code === "IDM" ? [] : [code.toLowerCase()], synced: false, changed: true })),
		});
		const finish: (() => void)[] = [];
		const sync = vi.spyOn(backend, "nextcloudSync").mockImplementation(() => ({
			done: new Promise((resolve) => finish.push(() => resolve({ result: { ...synced, added: ["a.pdf"] }, warnings: [] }))), cancel() {},
		}));
		void shared.connect(link, semester);
		await vi.waitFor(() => expect(texts(host.modals[0]!.modalEl)).toContain("Selected: up to 300 MB."));
		expect(texts(host.modals[0]!.modalEl)).not.toContain("IDM");
		host.toggles.at(-1)!.change(false); // ISS
		expect(texts(host.modals[0]!.modalEl)).toContain("Selected: up to 200 MB.");
		button(host.modals[0]!.modalEl, "Download")!.events.get("click")!();

		await vi.waitFor(() => expect(finish).toHaveLength(1));
		expect(showSubjects).toHaveBeenCalled();
		await view.refresh();
		expect(texts(view.contentEl)).toContain("Waiting");
		finish[0]!();
		await vi.waitFor(() => expect(finish).toHaveLength(2));
		finish[1]!();
		await vi.waitFor(() => expect(host.notices).toEqual(["IAL shared materials: 1 new", "IFJ shared materials: 1 new"]));
		expect(sync.mock.calls.map(([payload, , code]) => [code, payload.skip])).toEqual([["IAL", []], ["IFJ", ["old"]]]);
		expect(settings.subjects[`${semester}/ISS`]).toBeUndefined();
	});

	it("fetches the Nextcloud materials of the selected subjects unless their toggle is off", async () => {
		const subject = (code: string) => ({ code, title: `${code} title`, url: `https://moodle.vut.cz/course/view.php?id=${code}` });
		vi.spyOn(backend, "probeStartPage").mockResolvedValue({
			structured: true, requires_auth: false,
			semesters: [{ id: "w", title: "Winter", semester_key: semester, subjects: [subject("ISS"), subject("IFJ"), subject("IDM")] }],
		} as never);
		vi.mocked(backend.nextcloudCheck).mockResolvedValue({ folders: [{ name: "iss", size: 1.6e9 }, { name: "ifj", size: 2e6 }], subjects: [] });
		const order: string[] = [];
		const run = (result: unknown) => ({ done: Promise.resolve({ result, warnings: [] }), cancel() {} }) as never;
		vi.spyOn(backend, "crawl").mockImplementation((_session, _url, _to, code) => { order.push(`crawl ${code}`); return run({}); });
		vi.spyOn(backend, "nextcloudSync").mockImplementation((_share, _semester, code) => { order.push(`nextcloud ${code}`); return run({ ...synced, added: ["a.pdf"] }); });
		const start = new StartView({} as WorkspaceLeaf, {
			backend: () => backend, shared, workspaceRoot: () => root, vaultBasePath: () => root, semester: () => semester,
			rememberDevice: () => true, onImported: () => {}, openSettings,
			moodle: { state: "disconnected", message: "", subscribe: () => () => {} },
		} as unknown as StartDeps);
		await shared.check(semester);
		await start.onOpen();
		const closed = (): Dom | undefined => (start.contentEl as unknown as Dom).all().find((el) => el.attrs["aria-expanded"] === "false");
		closed()!.events.get("click")!(); // Add material
		await vi.waitFor(() => expect(closed()).toBeDefined());
		closed()!.events.get("click")!(); // Winter
		expect(texts(start.contentEl)).toContain("ISS | ISS title | Nextcloud 1.6 GB | IFJ | IFJ title | Nextcloud 2 MB | IDM | IDM title");

		const check = (on: boolean): void => {
			const box = (start.contentEl as unknown as Dom).all().find((el) => el.attrs["aria-label"] === "Select all subjects in Winter")!;
			box.checked = on;
			box.events.get("change")!();
		};
		const values = (): boolean[] => host.toggles.slice(-2).map(({ value }) => value);
		expect(values()).toEqual([false, false]);
		check(true);
		expect(values()).toEqual([true, true]);
		expect(texts(start.contentEl)).toContain("Nextcloud up to 1.6 GB");
		host.toggles.at(-2)!.change(false); // ISS
		expect(texts(start.contentEl)).toContain("Nextcloud up to 2 MB");
		check(false);
		expect(values()).toEqual([false, false]);
		check(true);
		expect(values()).toEqual([false, true]);
		button(start.contentEl, "Fetch 3 subjects")!.events.get("click")!();
		await vi.waitFor(() => expect(host.notices).toHaveLength(1));
		expect(order).toEqual(["crawl ISS", "crawl IFJ", "crawl IDM", "nextcloud IFJ"]);
		expect(Object.entries(settings.subjects).map(([key, { enabled }]) => [key, enabled])).toEqual([[`${semester}/IFJ`, true]]);

		// Only the shared files of a subject, which does not have to be in the workspace.
		check(false);
		host.toggles.at(-2)!.change(true);
		host.toggles.at(-1)!.change(false);
		button(start.contentEl, "Fetch 1 subject")!.events.get("click")!();
		await vi.waitFor(() => expect(host.notices).toHaveLength(2));
		expect(order.slice(4)).toEqual(["nextcloud ISS"]);

		await shared.disconnect();
		start.renderCatalogSection();
		expect(texts(start.contentEl)).toContain("Add the Nextcloud link in the settings");
		button(start.contentEl, "Settings")!.events.get("click")!();
		expect(openSettings).toHaveBeenCalled();
		expect(texts(start.contentEl)).not.toContain("Nextcloud 2 MB");
	});

	it("moves the files to one folder for all subjects and back, and lists them in the panel either way", async () => {
		await listFiles({ "exams/a.pdf": "a" });
		const together = join(root, "Nextcloud/ISS");
		expect(await shared.setSeparate(true)).toEqual([]);
		expect(await readFile(join(together, "exams/a.pdf"), "utf8")).toBe("a");
		expect([settings.separate, shared.hasList(semester, "ISS"), backend.folderOf(semester, address)]).toEqual([true, true, together]);
		expect((await shared.listItems(semester, address)).items.map((item) => item.path)).toEqual(["exams/a.pdf"]);
		await view.refresh();
		expect(button(view.contentEl, "Open ISS shared materials graph")).toBeDefined();

		// Something else has the name: nothing is moved or replaced.
		await put(folder, "mine.md", "mine");
		expect(await shared.setSeparate(false)).toEqual([together]);
		await rm(folder, { recursive: true });
		expect(await shared.setSeparate(false)).toEqual([]);
		expect(await readFile(join(folder, "exams/a.pdf"), "utf8")).toBe("a");
	});

	it("does not offer to connect with a link that the server refuses", async () => {
		settings = { enabled: false, secret: "", separate: false, subjects: {} };
		vi.mocked(backend.nextcloudCheck).mockRejectedValue(new BackendError("failed", "nextcloud: link-refused", "nextcloud-check"));
		const connected = shared.connect(link, semester);
		await vi.waitFor(() => expect(texts(host.modals[0]!.modalEl)).toContain("The shared link does not work."));
		expect(button(host.modals[0]!.modalEl, "Connect")).toBeUndefined();
		host.modals[0]!.close();
		expect(await connected).toBe(false);
		expect(settings.enabled).toBe(false);
	});

	it("shows a dead link with a way to the settings, and checks only once until asked", async () => {
		const check = vi.mocked(backend.nextcloudCheck).mockRejectedValue(new BackendError("failed", "nextcloud: link-refused", "nextcloud-check"));
		await view.refresh();
		await shared.check(semester);
		await view.refresh();
		expect(check).toHaveBeenCalledTimes(1);
		expect(texts(view.contentEl)).toContain("The shared link does not work.");
		button(view.contentEl, "Settings")!.events.get("click")!();
		expect(openSettings).toHaveBeenCalled();
		button(view.contentEl, "Refresh")!.events.get("click")!();
		await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
	});

	it("deletes a file from the graph and offers it again in its folder's properties", async () => {
		await listFiles({ "6_midterm/2019/a.pdf": "a", "6_midterm/b.pdf": "b" });
		await writeFile(join(folder, ".fit-nextcloud.json"), JSON.stringify({
			v: 1, filter: "", folders: {},
			files: Object.fromEntries(["6_midterm/2019/a.pdf", "6_midterm/b.pdf"].map((path) => [path, { etag: "e", size: 1, sha256: "of the server version" }])),
		}));
		const select = vi.fn();
		const graph = new GraphView({} as WorkspaceLeaf, {
			backend: () => backend,
			context: () => ({ semester, subject: address }),
			onSelect: select,
			deleteNode: async (context, itemId) => {
				if (await shared.confirmDelete(context.semester, context.subject, itemId)) await backend.deleteNode(context.semester, context.subject, itemId);
			},
		});
		await graph.onOpen();
		const nodes = (cls: string): Dom[] => (graph.contentEl as unknown as Dom).all().filter((el) => (el.attrs.class ?? "").split(" ").includes(cls));
		const drawn = nodes("is-item").length;

		// The file differs from what the server sent, so deleting it loses the edit: ask first.
		nodes("is-item")[0]!.events.get("contextmenu")!({ preventDefault() {} });
		const remove = host.menus.at(-1)!.items.find((i) => i.title === "Delete local file")!;
		remove.onClick!();
		await vi.waitFor(() => expect(host.modals).toHaveLength(1));
		host.modals[0]!.close();
		await Promise.resolve();
		expect((await backend.listItems(semester, address)).shared!.deleted).toEqual([]);
		remove.onClick!();
		await vi.waitFor(() => expect(host.modals).toHaveLength(1));
		button(host.modals[0]!.modalEl, "Delete")!.events.get("click")!();
		await vi.waitFor(() => expect(nodes("is-item")).toHaveLength(drawn - 1));

		nodes("is-section")[0]!.events.get("click")!({});
		const selection = select.mock.calls.at(-1)![0];
		expect(selection).toMatchObject({ kind: "folder", semester, subject: address, section: expect.any(String) });
		const download = vi.fn(async () => {});
		const inspector = new InspectorView({} as WorkspaceLeaf, { backend: () => backend, downloadDeleted: download });
		await inspector.setSelection(selection);
		const [gone] = (await backend.listItems(semester, address)).shared!.deleted;
		expect(texts(inspector.contentEl)).toContain("1 file | Deleted files (1)");
		expect(texts(inspector.contentEl).split(" | ")).toContain(gone!.path.slice("6_midterm/".length));
		button(inspector.contentEl, "Download")!.events.get("click")!();
		expect(download).toHaveBeenCalledWith({ semester, subject: address }, [gone!.path]);
		await graph.onClose();
	});

	it("downloads deleted files by path and says which are gone from the server", async () => {
		const sync = vi.spyOn(backend, "nextcloudSync").mockReturnValue({
			done: Promise.resolve({ result: { ...synced, failed: [{ path: "a.pdf", reason: "not-found" }] }, warnings: [] }), cancel() {},
		});
		await expect(shared.download(semester, address, ["a.pdf"])).rejects.toThrow("a.pdf: no longer on the server");
		expect(sync.mock.calls[0]![0]).toEqual({ v: 1, share: link, only: ["a.pdf"] } satisfies SharePayload);
	});
});

describe("study map", () => {
	type Dom = InstanceType<typeof host.Element>;
	interface Sim { id: string; x: number; y: number; node: GraphNode }
	const list = (code: string, titles: string[], rated = ""): string =>
		[`code = "${code}"`, `title = "${code} title"`, "", "[[sections]]", 'id = "s"', 'title = "Lectures"', ""].join("\n") +
		titles.map((title, i) => `\n[[items]]\nid = "manual-${i + 1}"\nsection = "s"\nkind = "note"\ntitle = "${title}"\npath = "${title}.md"\ndone = false\n${title === rated ? "rating = 3\n" : ""}`).join("");
	const iss = "ISS-Signals/ISS.toml";
	const shared = "ISS-Signals/Nextcloud/ISS.toml";
	let root: string;
	let backend: Backend;
	let graph: GraphView;
	let onSelect: ReturnType<typeof vi.fn>;

	const all = (cls: string): Dom[] => (graph.contentEl as unknown as Dom).all().filter((el) => (el.attrs.class ?? "").split(" ").includes(cls));
	const chips = (): Dom[] => all("fit-graph-subject-legend")[0]!.children.filter((el) => el.tag === "button");
	const chipState = (): string[] => chips().map((chip) => `${chip.children.map((c) => c.textContent).join("")} ${chip.attrs["aria-pressed"]}`);
	const click = async (text: string): Promise<void> => {
		chips().find((chip) => chip.children.some((c) => c.textContent === text))!.events.get("click")!();
		const on = chips().filter((chip) => chip.attrs["aria-pressed"] === "true").length;
		await vi.waitFor(() => expect(inner().simNodes.filter((sim) => sim.node.kind === "course")).toHaveLength(on));
	};
	/** Clicks the Nextcloud button of the toolbar and waits for the given subject nodes. */
	const nextcloud = async (courses: number): Promise<void> => {
		cloud().events.get("click")!();
		await vi.waitFor(() => expect(inner().simNodes.filter((sim) => sim.node.kind === "course")).toHaveLength(courses));
	};
	const cloud = (): Dom => all("fit-graph-toolbar")[0]!.children.find((el) => el.children.some((c) => c.textContent === "Nextcloud"))!;
	const nameOf = (node: Dom): string => node.children.find((el) => el.tag === "title")!.textContent;
	const item = (label: string): Dom => all("is-item").find((el) => nameOf(el).startsWith(label))!;
	const showAll = async (): Promise<void> => {
		all("fit-graph-all")[0]!.events.get("click")!();
		await vi.waitFor(() => expect(chips().map((chip) => chip.attrs["aria-pressed"])).not.toContain("false"));
	};
	const menu = (title: string): void => {
		all("fit-graph-more")[0]!.events.get("click")!({});
		host.menus.at(-1)!.items.find((i) => i.title === title)!.onClick!();
	};
	const inner = () => graph as unknown as { simNodes: Sim[]; viewport: { scale: number; tx: number; ty: number } };
	const sims = (): Map<string, Sim> => new Map(inner().simNodes.map((sim) => [sim.node.label, sim]));
	const write = (path: string, text: string): Promise<void> => put(root, `${semester}/${path}`, text);
	/** What Obsidian says when a file in the vault got other content. */
	const modified = (path: string): void => {
		for (const { name, handler } of host.vaultEvents) if (name === "modify") handler({ path: `${semester}/${path}` });
	};
	const open = async (pages?: PageCounts): Promise<void> => {
		graph = new GraphView({} as WorkspaceLeaf, { backend: () => backend, context: () => ({ semester, subject: "ISS" }), onSelect, pages });
		await graph.onOpen();
	};

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "fit-tracker-map-"));
		host.app.vault.adapter.base = root;
		await write(iss, list("ISS", ["Fourier", "Laplace"], "Laplace"));
		await write(shared, list("ISS", ["Exam"]));
		await write("IFJ-Languages/IFJ.toml", list("IFJ", ["Automata"]));
		backend = new Backend({ root, script: "" });
		vi.spyOn(backend, "links").mockResolvedValue({ manifest: "", notes: [] });
		onSelect = vi.fn();
	});
	afterEach(async () => {
		await graph.onClose();
		vi.restoreAllMocks();
		await rm(root, { recursive: true, force: true });
	});

	it("shows shared materials next to their subject with one button, and keeps the rest as it is", async () => {
		await open();
		expect([chipState(), cloud().attrs["aria-pressed"]]).toEqual([["IFJ false", "ISS true"], "false"]);
		item("Fourier").events.get("click")!({ stopPropagation() {} });
		const before = { ...sims().get("Fourier")! };
		const view = { scale: 0.5, tx: 450 - before.x / 2, ty: 300 - before.y / 2 }; // Fourier is in the middle
		inner().viewport = view;
		const read = vi.spyOn(backend, "listItems");

		await nextcloud(2);
		expect([chipState(), cloud().attrs["aria-pressed"]]).toEqual([["IFJ false", "ISS true"], "true"]);
		expect(all("fit-graph-subtitle")[0]!.textContent).toBe("ISS · ISS title");
		expect(read.mock.calls.map(([, subject]) => subject)).toEqual(["ISS/Nextcloud"]);
		const { x, y } = sims().get("Fourier")!;
		expect([x, y, inner().viewport]).toEqual([before.x, before.y, view]);
		// It takes a free spot, although the user looks at a place that is taken.
		const [own, theirs] = [false, true].map((other) => subjectCircle(inner().simNodes.filter((sim) => sim.id.includes("Nextcloud") === other), 1));
		expect(Math.hypot(own!.x - theirs!.x, own!.y - theirs!.y)).toBeGreaterThan(own!.r + theirs!.r);
		expect(all("is-selected").map((el) => nameOf(el).split(" ")[0])).toEqual(["Fourier"]);
		expect(new Set(inner().simNodes.map((sim) => sim.id)).size).toBe(7); // two hubs, two sections, three notes

		// Both lists have the code ISS and an item "manual-1": each node belongs to its own list.
		item("Exam").events.get("click")!({ stopPropagation() {} });
		expect(onSelect.mock.calls.at(-1)![0]).toMatchObject({ semester, subject: "ISS/Nextcloud", section: "s", address: "manual-1" });

		const state = graph.getState();
		expect(state).toMatchObject({ subjects: [{ semester, subject: "ISS" }, { semester, subject: "ISS/Nextcloud" }] });
		await graph.onClose();
		await open();
		await graph.setState(JSON.parse(JSON.stringify(state)), {} as never);
		expect([chipState(), cloud().attrs["aria-pressed"]]).toEqual([["IFJ false", "ISS true"], "true"]);

		// A subject leaves the map with its shared materials.
		chips()[1]!.events.get("click")!();
		await vi.waitFor(() => expect(inner().simNodes).toHaveLength(0));
		expect([inner().simNodes.length, all("fit-graph-message")[0]?.textContent]).toEqual([0, "No subject on the map. Choose one above."]);
		await click("IFJ");
		expect([...sims().keys()]).toContain("Automata");
	});

	it("remembers the Nextcloud button, also for materials that are downloaded later", async () => {
		await rm(join(root, semester, shared));
		let saved: object = {};
		const graphConfig = { load: async () => saved as never, save: async (config: object) => { saved = config; }, reset: async () => ({}) as never };
		const start = async (): Promise<void> => {
			graph = new GraphView({} as WorkspaceLeaf, { backend: () => backend, context: () => ({ semester, subject: "ISS" }), onSelect, graphConfig });
			await graph.onOpen();
		};
		const courses = (): string[] => inner().simNodes.filter((sim) => sim.node.kind === "course").map((sim) => sim.node.subjectContext?.subject ?? "ISS").sort();
		await start();
		cloud().events.get("click")!();
		expect(host.notices.at(-1)).toContain("No Nextcloud materials are downloaded");
		const { x } = sims().get("Fourier")!;

		await write(shared, list("ISS", ["Exam"]));
		for (const { name, handler } of host.vaultEvents) if (name === "create") handler({ path: `${semester}/${shared}` });
		await vi.waitFor(() => expect(courses()).toEqual(["ISS", "ISS/Nextcloud"]));
		expect(sims().get("Fourier")!.x).toBe(x);

		await graph.onClose();
		await start();
		expect(courses()).toEqual(["ISS", "ISS/Nextcloud"]);
		await showAll();
		expect(courses()).toEqual(["IFJ", "ISS", "ISS/Nextcloud"]);
		await nextcloud(2);
		expect([courses(), cloud().attrs["aria-pressed"]]).toEqual([["IFJ", "ISS"], "false"]);
	});

	it("previews any subject of the share, and downloads one file, a folder or all of it", async () => {
		const files = ["exams/a.pdf", "exams/b.pdf", "readme.md"].map((path) => ({ path, size: 1e6 }));
		const folder = join(root, "Nextcloud/XYZ");
		const share = "https://nextcloud.fit.vutbr.cz/s/SecretToken123";
		vi.spyOn(backend, "nextcloudCheck").mockResolvedValue({ folders: [{ name: "iss", size: 5e6 }, { name: "xyz", size: 3e6 }], subjects: [] });
		const listing = vi.spyOn(backend, "nextcloudList").mockResolvedValue({ folder: "xyz", files });
		const sync = vi.spyOn(backend, "nextcloudSync").mockImplementation((payload) => {
			const added = payload.only ?? files.map(({ path }) => path);
			const done = async () => {
				for (const path of added) await put(folder, path, path);
				const items = added.map((path) => `[[items]]\nid = "${path}"\nsection = "${path.includes("/") ? "exams" : "general"}"\nkind = "material"\ntitle = "${path.split("/").at(-1)}"\npath = "${path}"\ndone = false\n`);
				await put(folder, "XYZ.toml", ['code = "XYZ"\ntitle = "Shared materials"\n', ...["exams", "general"].map((id) => `[[sections]]\nid = "${id}"\ntitle = "${id}"\n`), ...items].join("\n"));
				return { result: { manifest: null, folder, added, updated: [], copied: [], removed_on_server: [], skipped: [], failed: [] }, warnings: [] };
			};
			return { done: done() as never, cancel() {} };
		});
		const settings: SharedSettings = { enabled: true, secret: "s", separate: false, subjects: {} };
		const materials = new SharedMaterials({ secretStorage: { getSecret: () => share } } as never, {
			backend: () => backend, settings: () => settings,
			saveSettings: async () => {}, changed() {}, synced: () => graph.refresh(),
		} as unknown as SharedDeps);
		graph = new GraphView({} as WorkspaceLeaf, {
			backend: () => backend, context: () => ({ semester, subject: "ISS" }), onSelect,
			nextcloud: Object.assign(materials, {
				pick: async (shown: string | null) => {
					const code = await SharedMaterials.prototype.pick.call(materials, shown!);
					return code === null ? null : { semester: shown!, subject: `${code}/Nextcloud` };
				},
			}) as never,
		});
		await graph.onOpen();
		const [download] = all("fit-graph-download");
		expect(download!.attrs.class).toContain("is-hidden");

		menu("Preview any subject on Nextcloud");
		await vi.waitFor(() => expect(host.modals).toHaveLength(1));
		const options = (host.modals[0]!.contentEl as Dom).children;
		expect(options.map((el) => el.children.map((c) => c.textContent).join(" "))).toEqual(["ISS ISS title downloaded, 5 MB", "XYZ 3 MB"]);
		options[1]!.events.get("click")!();
		await vi.waitFor(() => expect([...sims().keys()]).toEqual(expect.arrayContaining(["exams", "a.pdf", "b.pdf", "readme.md"])));
		expect(existsSync(folder)).toBe(false);
		expect([download!.textContent, download!.attrs.class?.includes("is-hidden")]).toEqual(["Download 3 files, 3 MB", false]);
		expect(sims().get("a.pdf")!.node.kind).toBe("external");
		const ids = new Map([...sims()].map(([label, { id }]) => [label, id]));

		// One file: its folder and the others stay where they are.
		const at = { x: sims().get("exams")!.x, y: sims().get("exams")!.y };
		await materials.download(semester, "XYZ/Nextcloud", ["exams/a.pdf"]);
		await vi.waitFor(() => expect(download!.textContent).toBe("Download 2 files, 2 MB"));
		expect([sims().get("exams")!.id, sims().get("exams")!.x, sims().get("exams")!.y]).toEqual([ids.get("exams"), at.x, at.y]);
		expect(inner().simNodes.filter((sim) => sim.node.kind === "external")).toHaveLength(2);
		expect(listing).toHaveBeenCalledTimes(1);

		download!.events.get("click")!();
		await vi.waitFor(() => expect(download!.attrs.class).toContain("is-hidden"));
		expect(inner().simNodes.filter((sim) => sim.node.kind === "external")).toHaveLength(0);
		expect(sync.mock.calls.map(([payload]) => payload.only)).toEqual([["exams/a.pdf"], undefined]);
		expect(JSON.stringify(graph.getState())).not.toContain("SecretToken123");
	});

	it("leaves shared lists off for all subjects", async () => {
		await open();
		await showAll();
		expect(chipState()).toEqual(["IFJ true", "ISS true"]);
		expect(cloud().attrs["aria-pressed"]).toBe("false");
	});

	it("reads a list again when it changes on disk, and only that one", async () => {
		await open();
		await showAll();
		await nextcloud(3);
		await new Promise((resolve) => setTimeout(resolve, 20));
		const read = vi.spyOn(backend, "listItems");
		const links = vi.mocked(backend.links).mockClear();
		const text = list("ISS", ["Fourier", "Laplace", "Sampling"], "Laplace");
		const { x, y } = sims().get("Automata")!;
		await write(iss, text);
		for (let i = 0; i < 5; i++) modified(iss);
		modified("IFJ-Languages/notes.md"); // not a list
		await vi.waitFor(() => expect(sims().has("Sampling")).toBe(true));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(read.mock.calls.map(([, subject]) => subject)).toEqual(["ISS"]);
		expect(links.mock.calls.map(([, subject]) => subject)).toEqual(["ISS"]);
		// Not written: that would be the next change to react to.
		expect(await readFile(join(root, semester, iss), "utf8")).toBe(text);
		expect(Math.hypot(sims().get("Automata")!.x - x, sims().get("Automata")!.y - y)).toBeLessThan(30);

		await write(iss, "code = ");
		modified(iss);
		await vi.waitFor(() => expect(all("is-unreadable").map((el) => el.textContent)).toEqual(["ISS cannot be read"]));
		expect(sims().has("Sampling")).toBe(true);

		expect(host.vaultEvents).toHaveLength(4);
		(graph as unknown as { unload(): void }).unload();
		expect(host.vaultEvents).toHaveLength(0);
	});

	it("shows what it knows beside a broken list, and recovers when that is repaired", async () => {
		await write("IFJ-Languages/IFJ.toml", "code = ");
		await open();
		expect(all("fit-graph-error")).toHaveLength(1);
		await write("IFJ-Languages/IFJ.toml", list("IFJ", ["Automata"]));
		modified("IFJ-Languages/IFJ.toml");
		await vi.waitFor(() => expect(sims().has("Fourier")).toBe(true));
		expect(all("fit-graph-error")).toHaveLength(0);

		await write("IDM-New/IDM.toml", "code = ");
		await graph.refresh();
		expect([sims().has("Fourier"), all("is-unreadable").map((el) => el.textContent)]).toEqual([true, ["The subject list cannot be read"]]);
		expect(chipState()).toEqual(["IFJ false", "ISS true"]);
	});

	it("sizes an unrated document by its pages, and leaves a rated one alone", async () => {
		await write("ISS-Signals/Fourier.md", "x".repeat(CHARS_PER_PAGE * 42));
		await write("ISS-Signals/Laplace.md", "x".repeat(CHARS_PER_PAGE * 200));
		const pages = new PageCounts({ cacheFile: join(root, "pages.json"), base: root, openPdfs: () => Promise.reject(new Error("no PDF here")) });
		await open(pages);
		const rated = sims().get("Laplace")!.node.r;
		await vi.waitFor(() => expect(nameOf(item("Fourier"))).toBe("Fourier - unrated, 42 pages, about 5/10, not done"));
		const { r, dashed } = sims().get("Fourier")!.node;
		expect([r > rated, dashed]).toEqual([true, true]);
		expect(sims().get("Laplace")!.node.r).toBe(rated);
		expect(all("fit-graph-status-text").map((el) => el.textContent).sort()).toEqual(["3", "~5"]);
		expect(await readFile(join(root, semester, iss), "utf8")).toBe(list("ISS", ["Fourier", "Laplace"], "Laplace"));
	});
});
