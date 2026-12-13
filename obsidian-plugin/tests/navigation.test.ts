import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceLeaf } from "obsidian";
import type { Backend } from "../src/backend";
import type { ListItemsResult, Subject } from "../src/contract";
import type FitTrackerPlugin from "../src/main";

const host = vi.hoisted(() => {
	class Element {
		children: Element[] = [];
		parent: Element | null = null;
		attrs: Record<string, string> = {};
		events = new Map<string, () => unknown>();
		textContent = "";
		value = "";
		clientWidth = 900;
		clientHeight = 600;
		style = { setProperty() {} };
		constructor(public tag = "div") {}
		createEl(tag: string, options: { text?: string; cls?: string; attr?: Record<string, string> } = {}) {
			const element = new Element(tag);
			element.textContent = options.text ?? "";
			element.attrs = { ...options.attr, class: options.cls ?? "" };
			this.appendChild(element);
			return element;
		}
		createDiv(options = {}) { return this.createEl("div", options); }
		createSpan(options = {}) { return this.createEl("span", options); }
		setText(text: string) { this.textContent = text; }
		setAttr(name: string, value: string) { this.attrs[name] = value; }
		setAttribute(name: string, value: string) { this.setAttr(name, value); }
		addClass(...names: string[]) { this.attrs.class = `${this.attrs.class ?? ""} ${names.join(" ")}`; }
		removeClass() {}
		toggleClass() {}
		empty() { this.children = []; }
		appendChild(element: Element) { element.parent = this; this.children.push(element); }
		remove() {
			if (this.parent) this.parent.children = this.parent.children.filter(element => element !== this);
		}
		addEventListener(name: string, callback: () => unknown) { this.events.set(name, callback); }
		all(): Element[] { return [this, ...this.children.flatMap(child => child.all())]; }
	}
	const app = { workspace: { requestSaveLayout: vi.fn() } };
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
	class ToggleComponent {
		setValue() { return this; }
		onChange() { return this; }
	}
	return { Element, ItemView, DropdownComponent, ToggleComponent, dropdowns, app };
});

vi.mock("obsidian", () => ({
	ItemView: host.ItemView,
	DropdownComponent: host.DropdownComponent,
	ToggleComponent: host.ToggleComponent,
	SliderComponent: class {},
	FileSystemAdapter: class {},
	TFile: class {},
	Notice: class {},
	setIcon() {},
	normalizePath: (path: string) => path,
}));

import { GraphView } from "../src/views/graph";
import { InspectorView } from "../src/views/inspector";
import { SubjectsView } from "../src/view";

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
	host.app.workspace.requestSaveLayout.mockClear();
	vi.stubGlobal("document", { createElementNS: (_namespace: string, tag: string) => new host.Element(tag) });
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
