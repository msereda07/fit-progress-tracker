import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App, Plugin, WorkspaceLeaf } from "obsidian";
import type { ElectronCookie } from "../src/session-model";

const host = vi.hoisted(() => {
	class Element {
		children: Element[] = [];
		parent: Element | null = null;
		attrs: Record<string, string> = {};
		events = new Map<string, (event?: unknown) => unknown>();
		value = "";
		disabled = false;
		classList = {
			add: (...names: string[]) => {
				this.attrs.class = `${this.attrs.class ?? ""} ${names.join(" ")}`.trim();
			},
		};
		constructor(public tag = "div") {}
		createEl(tag: string, options: { cls?: string; type?: string; attr?: Record<string, string> } = {}) {
			const el = new Element(tag);
			el.attrs = { ...options.attr, class: options.cls ?? "" };
			if (options.type) el.attrs.type = options.type;
			this.appendChild(el);
			return el;
		}
		createDiv(options = {}) {
			return this.createEl("div", options);
		}
		addClass(...names: string[]) {
			this.classList.add(...names);
		}
		setAttribute(name: string, value: string) {
			this.attrs[name] = value;
		}
		getAttribute(name: string) {
			return this.attrs[name] ?? null;
		}
		empty() {
			this.children = [];
		}
		appendChild(el: Element) {
			el.parent = this;
			this.children.push(el);
		}
		remove() {
			if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
		}
		addEventListener(name: string, cb: (event?: unknown) => unknown) {
			this.events.set(name, cb);
		}
		querySelector(selector: string): Element | null {
			for (const child of this.children) {
				if (child.tag === selector) return child;
				const nested = child.querySelector(selector);
				if (nested) return nested;
			}
			return null;
		}
	}
	class ItemView {
		contentEl = new Element();
		containerEl = this.contentEl;
		constructor(public leaf: unknown) {}
		async setState() {}
	}
	const notices: string[] = [];
	class Notice {
		constructor(message: string) {
			notices.push(message);
		}
	}
	return { Element, ItemView, Notice, notices };
});

vi.mock("obsidian", () => ({
	ItemView: host.ItemView,
	Notice: host.Notice,
	setIcon() {},
}));

import {
	FALLBACK_PERSIST_PARTITION,
	FALLBACK_TEMP_PARTITION,
	FitBrowserView,
	ObsidianBrowser,
	VIEW_TYPE_BROWSER,
	VIEW_TYPE_WEBVIEWER,
	isWebViewerAvailable,
	resolveWebViewerPartition,
	type BrowserElectronSession,
} from "../src/views/browser";

const NOW = 1_700_000_000;

function makeCookie(overrides: Partial<ElectronCookie> = {}): ElectronCookie {
	return {
		name: "MoodleSession",
		value: "valid-moodle",
		domain: "moodle.vut.cz",
		hostOnly: true,
		path: "/",
		secure: true,
		httpOnly: true,
		session: false,
		expirationDate: NOW + 3600,
		sameSite: "lax",
		...overrides,
	};
}

function makeFakeSession(initial: ElectronCookie[] = []) {
	const setCalls: unknown[] = [];
	const removeCalls: Array<[string, string]> = [];
	let flushCalls = 0;
	let clearStorageCalls = 0;
	let permissionHandlerSet = false;
	const session: BrowserElectronSession = {
		cookies: {
			get: vi.fn(async () => [...initial]),
			set: vi.fn(async (details) => {
				setCalls.push(details);
			}),
			remove: vi.fn(async (url, name) => {
				removeCalls.push([url, name]);
			}),
			flushStore: vi.fn(async () => {
				flushCalls++;
			}),
		},
		clearStorageData: vi.fn(async () => {
			clearStorageCalls++;
		}),
		clearCache: vi.fn(async () => {}),
		setPermissionRequestHandler: vi.fn(() => {
			permissionHandlerSet = true;
		}),
	};
	return {
		session,
		setCalls,
		removeCalls,
		get flushCalls() {
			return flushCalls;
		},
		get clearStorageCalls() {
			return clearStorageCalls;
		},
		get permissionHandlerSet() {
			return permissionHandlerSet;
		},
	};
}

function makeFakeApp(options: {
	webviewerEnabled?: boolean;
	webviewPartition?: string;
	appId?: string;
	mountedWebviewPartition?: string;
	registeredViews?: Map<string, (leaf: WorkspaceLeaf) => unknown>;
}) {
	const viewCreators = new Map<string, (leaf: WorkspaceLeaf) => unknown>(options.registeredViews);
	const reloadSpy = vi.fn();
	const leaves: Array<{
		view: { getViewType(): string; containerEl?: unknown; onOpen?(): Promise<void>; setState?(s: unknown, r: unknown): Promise<void> } | null;
		setViewState: ReturnType<typeof vi.fn>;
		detach: ReturnType<typeof vi.fn>;
		updateHeader: ReturnType<typeof vi.fn>;
	}> = [];
	const revealLeaf = vi.fn(async () => {});

	const createLeaf = () => {
		const leaf = {
			view: null as { getViewType(): string; containerEl?: unknown } | null,
			detach: vi.fn(),
			updateHeader: vi.fn(),
			setViewState: vi.fn(async (vs: { type: string; state?: unknown }) => {
				if (vs.type === VIEW_TYPE_WEBVIEWER && options.webviewerEnabled) {
					const containerEl = new host.Element("div");
					if (options.mountedWebviewPartition) {
						const wv = containerEl.createEl("webview", { attr: { partition: options.mountedWebviewPartition } });
						(wv as unknown as { reload: () => void }).reload = reloadSpy;
					}
					leaf.view = { getViewType: () => VIEW_TYPE_WEBVIEWER, containerEl };
					return;
				}
				const creator = viewCreators.get(vs.type);
				if (creator) {
					const view = creator(leaf as unknown as WorkspaceLeaf) as {
						getViewType(): string;
						onOpen?(): Promise<void>;
						setState?(s: unknown, r: unknown): Promise<void>;
					};
					leaf.view = view;
					await view.onOpen?.();
					await view.setState?.(vs.state, {});
				} else {
					leaf.view = { getViewType: () => "empty" };
				}
			}),
		};
		leaves.push(leaf);
		return leaf;
	};

	const app = {
		appId: options.appId,
		...(options.webviewPartition !== undefined ? { getWebviewPartition: () => options.webviewPartition! } : {}),
		viewRegistry: {
			getViewCreatorByType: (type: string) =>
				type === VIEW_TYPE_WEBVIEWER ? (options.webviewerEnabled ? () => {} : undefined) : viewCreators.get(type),
		},
		workspace: {
			getLeaf: vi.fn(() => createLeaf()),
			getLeavesOfType: vi.fn((type: string) => leaves.filter((l) => l.view?.getViewType() === type)),
			revealLeaf,
		},
	};
	return { app: app as unknown as App, viewCreators, leaves, revealLeaf, reloadSpy };
}

beforeEach(() => {
	host.notices.length = 0;
	vi.stubGlobal("document", { createElement: (tag: string) => new host.Element(tag) });
});

describe("Web Viewer detection and partition resolution", () => {
	it("detects core webviewer availability and resolves partition via API or appId", () => {
		const enabled = makeFakeApp({ webviewerEnabled: true, webviewPartition: "persist:vault-xyz" });
		expect(isWebViewerAvailable(enabled.app)).toBe(true);
		expect(resolveWebViewerPartition(enabled.app)).toBe("persist:vault-xyz");

		const byAppId = makeFakeApp({ webviewerEnabled: true, appId: "abc123" });
		expect(resolveWebViewerPartition(byAppId.app)).toBe("persist:vault-abc123");

		const disabled = makeFakeApp({ webviewerEnabled: false, appId: "abc123" });
		expect(isWebViewerAvailable(disabled.app)).toBe(false);
	});
});

describe("ObsidianBrowser", () => {
	it("syncs presaved Moodle/FIT and site cookies before opening Obsidian's native Web Viewer tab", async () => {
		const fake = makeFakeApp({
			webviewerEnabled: true,
			webviewPartition: "persist:vault-main",
		});
		const sessions = new Map<string, ReturnType<typeof makeFakeSession>>();
		const webviewerSession = makeFakeSession([makeCookie({ value: "stale-guest" })]);
		sessions.set("persist:vault-main", webviewerSession);

		const callOrder: string[] = [];
		(webviewerSession.session.cookies.set as ReturnType<typeof vi.fn>).mockImplementation(async (details) => {
			callOrder.push(`cookie:${(details as { name: string }).name}`);
			webviewerSession.setCalls.push(details);
		});

		const browser = new ObsidianBrowser(fake.app, {
			moodleCookies: async () => [
				makeCookie({ name: "MoodleSession", value: "logged-in-moodle" }),
				makeCookie({ name: "fitsess", domain: "www.fit.vut.cz", value: "logged-in-fit" }),
				makeCookie({ name: "SSO", domain: "id.vut.cz", value: "never-synced" }),
			],
			siteCookies: async () => [
				makeCookie({ name: "SID", domain: ".google.com", hostOnly: false, value: "google-auth" }),
			],
			sessionForPartition: (partition) => sessions.get(partition)?.session ?? null,
			nowSeconds: () => NOW,
		});

		const wrappedGetLeaf = fake.app.workspace.getLeaf as ReturnType<typeof vi.fn>;
		const origImpl = wrappedGetLeaf.getMockImplementation()!;
		wrappedGetLeaf.mockImplementation((...args: unknown[]) => {
			callOrder.push("openLeaf");
			return origImpl(...args);
		});

		await browser.openUrl("https://moodle.vut.cz/course/view.php?id=99");

		expect(callOrder).toEqual(["cookie:MoodleSession", "cookie:fitsess", "cookie:SID", "openLeaf"]);
		expect(webviewerSession.flushCalls).toBe(1);
		expect(fake.leaves).toHaveLength(1);
		expect(fake.leaves[0].setViewState).toHaveBeenCalledWith({
			type: VIEW_TYPE_WEBVIEWER,
			state: { url: "https://moodle.vut.cz/course/view.php?id=99", navigate: true },
			active: true,
		});
		expect(fake.revealLeaf).toHaveBeenCalledWith(fake.leaves[0]);

		// Disconnect cleanup removes only the synced VUT cookies, leaving third-party cookies alone.
		await browser.clearSyncedAuth();
		expect(webviewerSession.removeCalls).toEqual([
			["https://moodle.vut.cz/", "MoodleSession"],
			["https://www.fit.vut.cz/", "fitsess"],
		]);
		expect(webviewerSession.flushCalls).toBe(2);
	});

	it("self-heals by syncing and reloading if Obsidian's Web Viewer mounts a different partition than predicted", async () => {
		const fake = makeFakeApp({
			webviewerEnabled: true,
			appId: "vault-1",
			mountedWebviewPartition: "persist:wvua-vault-1-clean",
		});
		const predictedSession = makeFakeSession();
		const actualSession = makeFakeSession();
		const sessions = new Map([
			["persist:vault-vault-1", predictedSession],
			["persist:wvua-vault-1-clean", actualSession],
		]);

		const browser = new ObsidianBrowser(fake.app, {
			moodleCookies: async () => [makeCookie()],
			sessionForPartition: (partition) => sessions.get(partition)?.session ?? null,
			nowSeconds: () => NOW,
		});

		await browser.openUrl("https://moodle.vut.cz/my/");

		expect(actualSession.setCalls).toHaveLength(1);
		expect(fake.reloadSpy).toHaveBeenCalledTimes(1);
	});

	it("falls back to the embedded Obsidian browser tab with presaved auth when Web Viewer is disabled", async () => {
		const fake = makeFakeApp({ webviewerEnabled: false });
		const fallbackSession = makeFakeSession();
		const sessions = new Map([[FALLBACK_PERSIST_PARTITION, fallbackSession]]);

		const browser = new ObsidianBrowser(fake.app, {
			moodleCookies: async () => [makeCookie()],
			rememberDevice: () => true,
			sessionForPartition: (partition) => sessions.get(partition)?.session ?? null,
			nowSeconds: () => NOW,
		});
		const plugin = {
			registerView: (type: string, creator: (leaf: WorkspaceLeaf) => unknown) => {
				fake.viewCreators.set(type, creator);
			},
		} as unknown as Plugin;
		browser.register(plugin);

		await browser.openUrl("https://moodle.vut.cz/mod/assign/view.php?id=7");

		expect(fake.leaves).toHaveLength(1);
		expect(fake.leaves[0].view).toBeInstanceOf(FitBrowserView);
		expect(fake.leaves[0].setViewState).toHaveBeenCalledWith({
			type: VIEW_TYPE_BROWSER,
			state: { url: "https://moodle.vut.cz/mod/assign/view.php?id=7" },
			active: true,
		});
		expect(fallbackSession.permissionHandlerSet).toBe(true);
		expect(fallbackSession.setCalls).toHaveLength(1);

		const content = (fake.leaves[0].view as unknown as { contentEl: InstanceType<typeof host.Element> }).contentEl;
		const webview = content.querySelector("webview");
		expect(webview?.getAttribute("partition")).toBe(FALLBACK_PERSIST_PARTITION);
		expect(webview?.getAttribute("src")).toBe("https://moodle.vut.cz/mod/assign/view.php?id=7");

		await browser.clearSyncedAuth();
		expect(fallbackSession.clearStorageCalls).toBe(1);
	});

	it("uses the temporary fallback partition when rememberDevice is off and falls back to external when unregistered", async () => {
		const fake = makeFakeApp({ webviewerEnabled: false });
		const tempSession = makeFakeSession();
		const sessions = new Map([[FALLBACK_TEMP_PARTITION, tempSession]]);
		const externalFallback = vi.fn();

		const unregistered = new ObsidianBrowser(fake.app, {
			openExternalFallback: externalFallback,
		});
		await unregistered.openUrl("https://www.fit.vut.cz/study/course/IAL/");
		expect(externalFallback).toHaveBeenCalledWith("https://www.fit.vut.cz/study/course/IAL/");

		const registered = new ObsidianBrowser(fake.app, {
			moodleCookies: async () => [makeCookie({ session: true, expirationDate: undefined })],
			rememberDevice: () => false,
			sessionForPartition: (partition) => sessions.get(partition)?.session ?? null,
			nowSeconds: () => NOW,
		});
		registered.register({
			registerView: (type: string, creator: (leaf: WorkspaceLeaf) => unknown) => {
				fake.viewCreators.set(type, creator);
			},
		} as unknown as Plugin);
		await registered.openUrl("https://moodle.vut.cz/my/");
		expect(tempSession.setCalls).toHaveLength(1);
	});

	it("blocks non-http/https links without opening tabs or external fallback", async () => {
		const fake = makeFakeApp({ webviewerEnabled: true, webviewPartition: "persist:vault-main" });
		const externalFallback = vi.fn();
		const browser = new ObsidianBrowser(fake.app, { openExternalFallback: externalFallback });

		await browser.openUrl("javascript:alert(1)");
		await browser.openUrl("file:///etc/passwd");

		expect(fake.leaves).toHaveLength(0);
		expect(externalFallback).not.toHaveBeenCalled();
		expect(host.notices).toHaveLength(2);
	});
});
