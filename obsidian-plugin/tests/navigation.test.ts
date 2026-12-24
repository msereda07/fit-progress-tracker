import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join, relative } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceLeaf } from "obsidian";
import { Backend, BackendError } from "../src/backend";
import type { ListItemsResult, NextcloudSyncResult, Subject } from "../src/contract";
import type FitTrackerPlugin from "../src/main";

const host = vi.hoisted(() => {
	class Element {
		children: Element[] = [];
		parent: Element | null = null;
		attrs: Record<string, string> = {};
		events = new Map<string, (event?: unknown) => unknown>();
		textContent = "";
		value = "";
		disabled = false;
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
		appendChild(element: Element) { element.parent = this; this.children.push(element); }
		remove() {
			if (this.parent) this.parent.children = this.parent.children.filter(element => element !== this);
		}
		addEventListener(name: string, callback: (event?: unknown) => unknown) { this.events.set(name, callback); }
		all(): Element[] { return [this, ...this.children.flatMap(child => child.all())]; }
	}
	const app = {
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
		constructor(public leaf: unknown) {}
		async setState() {}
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
				onClick(fn: () => unknown) { entry.onClick = fn; return api; },
			};
			cb(api);
			this.items.push(entry);
			return this;
		}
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
	const notices: string[] = [];
	class Notice { constructor(text: string) { notices.push(text); } }
	return {
		Element, ItemView, DropdownComponent, ToggleComponent, SliderComponent, Setting, Menu, Modal, Notice,
		menus, dropdowns, toggles, modals, notices, app,
	};
});

vi.mock("obsidian", () => ({
	ItemView: host.ItemView,
	DropdownComponent: host.DropdownComponent,
	ToggleComponent: host.ToggleComponent,
	Menu: host.Menu,
	Setting: host.Setting,
	SliderComponent: host.SliderComponent,
	FileSystemAdapter: class {},
	TFile: class {},
	Notice: host.Notice,
	Modal: host.Modal,
	setIcon() {},
	normalizePath: (path: string) => path,
}));

import { GraphView } from "../src/views/graph";
import { InspectorView } from "../src/views/inspector";
import { SubjectsView } from "../src/view";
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
	const dropdown = host.dropdowns[0];
	expect(dropdown.selectEl.children.map(option => option.attrs.value)).toEqual(["__all__", "IAL", "IFJ"]);
	expect(dropdown.selectEl.value).toBe("IAL");
	await dropdown.change("IFJ");
	expect(listItems).toHaveBeenLastCalledWith(semester, "IFJ");
	expect(graph.getState()).toEqual({ semester, subject: "IFJ" });
	expect(dropdown.selectEl.value).toBe("IFJ");
	const root = graph.contentEl as unknown as InstanceType<typeof host.Element>;
	const labels = root.all().filter(element => element.attrs.class === "fit-graph-hub-text");
	expect(labels.map(label => label.textContent)).toEqual(["IFJ"]);
	expect(subjectChanged).toHaveBeenCalledTimes(2);
	expect(host.app.workspace.requestSaveLayout).toHaveBeenCalled();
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
	const button = root.all().find(element => element.attrs["aria-label"] === "Open IFJ study graph");
	expect(button).toBeDefined();
	await button?.events.get("click")?.();
	expect(openGraph).toHaveBeenCalledWith(semester, "IFJ");
});

it("opens the clicked subject from the right-side subject list", async () => {
	const setViewState = vi.fn(async () => {});
	const revealLeaf = vi.fn(async () => {});
	const leaf = { setViewState };
	const plugin = {
		settings: { semester },
		shared: new SharedMaterials({} as never, { settings: () => parseSharedSettings(null) } as unknown as SharedDeps),
		backend: () => ({ root: "/vault", listSubjects: async () => subjects }),
		app: {
			workspace: {
				getLeavesOfType: () => [],
				getLeaf: () => leaf,
				revealLeaf,
			},
		},
	} as unknown as FitTrackerPlugin;
	const view = new SubjectsView({} as WorkspaceLeaf, plugin);
	await view.refresh();
	const root = view.contentEl as unknown as InstanceType<typeof host.Element>;
	const button = root.all().find(element => element.attrs["aria-label"] === "Open IFJ study graph");
	expect(button).toBeDefined();
	await button?.events.get("click")?.();
	expect(setViewState).toHaveBeenCalledWith({
		type: "fit-tracker-graph", active: true, state: { semester, subject: "IFJ" },
	});
	expect(revealLeaf).toHaveBeenCalledWith(leaf);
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
	const settingsBtn = root.all().find((el) => el.attrs["aria-label"] === "Graph settings")!;
	settingsBtn.events.get("click")?.();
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
	let view: SubjectsView;
	const openSettings = vi.fn();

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
		settings = { enabled: true, secret: "fit-share", subjects: {} };
		vi.spyOn(backend, "nextcloudCheck").mockResolvedValue({
			folders: 101, subjects: [{ code: "ISS", folders: ["iss"], synced: false, changed: true }],
		});
		vi.spyOn(backend, "nextcloudSubject").mockResolvedValue({
			folder: "iss", folders: [{ name: "1_lectures", size: 225e6 }, { name: "5_notes", size: 261e6 }], loose: 0, recordings: 8.1e9, free: 212e9,
		});
		const app = { secretStorage: { getSecret: (id: string) => (id === "fit-share" ? link : null) } };
		shared = new SharedMaterials(app as never, {
			backend: () => backend,
			settings: () => settings,
			saveSettings: async () => {},
			openSettings,
			openGraph: () => {},
			changed: () => view.paintShared(),
			synced: () => view.refresh(),
		});
		view = new SubjectsView({} as WorkspaceLeaf, { settings: { semester }, shared, backend: () => backend } as unknown as FitTrackerPlugin);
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
		host.modals[0]!.close();
		expect(settings.subjects).toEqual({});

		host.toggles.at(-1)!.change(true);
		await vi.waitFor(() => expect(button(host.modals[0]!.modalEl, "Download")).toBeDefined());
		const [, notes, recordings] = host.toggles.slice(-3);
		expect([notes!.value, recordings!.value]).toEqual([true, false]);
		notes!.change(false);
		expect(texts(host.modals[0]!.modalEl)).toContain("up to 225 MB");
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

	it("shows a dead link with a way to the settings, and checks only once until asked", async () => {
		const check = vi.mocked(backend.nextcloudCheck).mockRejectedValue(new BackendError("failed", "nextcloud: link-refused", "nextcloud-check"));
		await view.refresh();
		await shared.check(semester);
		await view.refresh();
		expect(check).toHaveBeenCalledTimes(1);
		expect(texts(view.contentEl)).toContain("The shared link no longer works.");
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
		expect(host.dropdowns[0]!.selectEl.children.map((option) => option.attrs.value)).toEqual(["ISS", address]);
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
