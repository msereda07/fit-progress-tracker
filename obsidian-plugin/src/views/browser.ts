// Opens web links inside Obsidian's built-in Web Viewer ("webviewer") with presaved FIT Tracker
// authentication cookies synced into its Electron session partition. When Obsidian's Web Viewer
// core plugin is disabled or unavailable, falls back to an embedded Obsidian browser tab that uses
// the same presaved cookies, and finally to window.open if no in-app browser can be created.

import { ItemView, Notice, setIcon } from "obsidian";
import type { App, Plugin, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { fallbackTabTitle, parseOpenableUrl, selectBrowserCookies } from "../browser-model";
import type { BrowserCookieSetDetails } from "../browser-model";
import type { ElectronCookie } from "../session-model";

export const VIEW_TYPE_WEBVIEWER = "webviewer";
export const VIEW_TYPE_BROWSER = "fit-tracker-browser";

export const FALLBACK_PERSIST_PARTITION = "persist:fpt-browser";
export const FALLBACK_TEMP_PARTITION = "fpt-browser-temp";

export interface BrowserElectronSession {
	readonly cookies: {
		get(filter: { url?: string }): Promise<ElectronCookie[]>;
		set(details: BrowserCookieSetDetails): Promise<void>;
		remove?(url: string, name: string): Promise<void>;
		flushStore?(): Promise<void>;
	};
	clearStorageData?(): Promise<void>;
	clearCache?(): Promise<void>;
	setPermissionRequestHandler?(
		handler: (contents: unknown, permission: string, callback: (allow: boolean) => void) => void,
	): void;
}

interface ElectronRemote {
	readonly session: {
		fromPartition(partition: string): BrowserElectronSession;
	};
}

interface ObsidianInternalApp {
	readonly appId?: string;
	getWebviewPartition?(): string;
	readonly viewRegistry?: {
		getViewCreatorByType?(type: string): unknown;
	};
	readonly internalPlugins?: {
		getEnabledPluginById?(id: string): unknown;
	};
}

interface WebViewElementLike {
	getAttribute?(name: string): string | null;
	setAttribute?(name: string, value: string): void;
	getURL?(): string;
	canGoBack?(): boolean;
	canGoForward?(): boolean;
	goBack?(): void;
	goForward?(): void;
	reload?(): void;
	loadURL?(url: string): Promise<void> | void;
}

export interface ObsidianBrowserDeps {
	/** Presaved Moodle/FIT cookies (from MoodleConnection). */
	moodleCookies?(): Promise<ElectronCookie[]> | ElectronCookie[];
	/** Presaved third-party sign-in cookies (from SiteSignIn). */
	siteCookies?(): Promise<ElectronCookie[]> | ElectronCookie[];
	/** Whether fallback browser sessions may persist cookies across restarts. */
	rememberDevice?(): boolean;
	/** Injectable Electron session lookup for tests; defaults to `@electron/remote`. */
	sessionForPartition?(partition: string): BrowserElectronSession | null;
	/** Injectable clock for tests; defaults to `Date.now() / 1000`. */
	nowSeconds?(): number;
	/** Injectable fallback when neither Web Viewer nor embedded tab can open; defaults to `window.open`. */
	openExternalFallback?(url: string): void;
}

function defaultSessionForPartition(partition: string): BrowserElectronSession | null {
	try {
		const remote: ElectronRemote = require("@electron/remote");
		return remote.session.fromPartition(partition);
	} catch {
		return null;
	}
}

function browserUserAgent(): string {
	const ua = typeof navigator !== "undefined" && typeof navigator.userAgent === "string" ? navigator.userAgent : "";
	return ua.replace(/ (?:obsidian|Electron)\/\S+/gi, "");
}

function findWebViewInView(view: unknown): WebViewElementLike | null {
	if (!view || typeof view !== "object") return null;
	const candidate = view as {
		containerEl?: { querySelector?(selector: string): unknown };
		contentEl?: { querySelector?(selector: string): unknown };
	};
	const found = candidate.containerEl?.querySelector?.("webview") ?? candidate.contentEl?.querySelector?.("webview");
	return found && typeof found === "object" ? (found as WebViewElementLike) : null;
}

function partitionOfView(view: unknown): string | null {
	const webview = findWebViewInView(view);
	const value = webview?.getAttribute?.("partition");
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** True when Obsidian's native Web Viewer core plugin is registered and available. */
export function isWebViewerAvailable(app: App): boolean {
	const internal = app as unknown as ObsidianInternalApp;
	try {
		if (typeof internal.viewRegistry?.getViewCreatorByType === "function") {
			return Boolean(internal.viewRegistry.getViewCreatorByType(VIEW_TYPE_WEBVIEWER));
		}
		if (typeof internal.internalPlugins?.getEnabledPluginById === "function") {
			return Boolean(internal.internalPlugins.getEnabledPluginById(VIEW_TYPE_WEBVIEWER));
		}
	} catch {
		return false;
	}
	return false;
}

/** Resolves the Electron storage partition used by Obsidian's built-in Web Viewer. */
export function resolveWebViewerPartition(app: App): string | null {
	const internal = app as unknown as ObsidianInternalApp;
	try {
		if (typeof internal.getWebviewPartition === "function") {
			const partition = internal.getWebviewPartition();
			if (typeof partition === "string" && partition.trim() !== "") return partition.trim();
		}
	} catch {
		// Fall through to workspace DOM / appId heuristics.
	}
	try {
		const leaves = app.workspace?.getLeavesOfType?.(VIEW_TYPE_WEBVIEWER) ?? [];
		for (const leaf of leaves) {
			const partition = partitionOfView(leaf.view);
			if (partition) return partition;
		}
	} catch {
		// Ignore workspace inspection failures.
	}
	if (typeof internal.appId === "string" && internal.appId.trim() !== "") {
		return `persist:vault-${internal.appId.trim()}`;
	}
	return null;
}

/**
 * Lightweight standalone helper used as the default when a view has no injected `openUrl` dep:
 * opens in Obsidian's built-in Web Viewer when available, otherwise falls back to `window.open`.
 */
export async function openInObsidianBrowser(app: App, rawUrl: string): Promise<void> {
	const url = parseOpenableUrl(rawUrl);
	if (!url) {
		new Notice("Cannot open invalid link.");
		return;
	}
	if (isWebViewerAvailable(app)) {
		const leaf = app.workspace.getLeaf("tab");
		try {
			await leaf.setViewState({
				type: VIEW_TYPE_WEBVIEWER,
				state: { url, navigate: true },
				active: true,
			});
			if (leaf.view?.getViewType?.() === VIEW_TYPE_WEBVIEWER) {
				await app.workspace.revealLeaf(leaf);
				return;
			}
			leaf.detach?.();
		} catch {
			try {
				leaf.detach?.();
			} catch {
				// ignore cleanup failure
			}
		}
	}
	window.open(url);
}

interface FallbackBrowserHost {
	fallbackPartition(): string;
	preparePartition(partition: string): Promise<void>;
	openExternal(url: string): void;
}

/**
 * Fallback embedded Obsidian browser tab used only when Obsidian's native Web Viewer core plugin
 * is disabled or unavailable (e.g. Obsidian 1.5-1.7).
 */
export class FitBrowserView extends ItemView {
	private currentUrl = "";
	private pageTitle = "";
	private webviewEl: (HTMLElement & WebViewElementLike) | null = null;
	private urlInputEl: HTMLInputElement | null = null;
	private backBtnEl: HTMLButtonElement | null = null;
	private forwardBtnEl: HTMLButtonElement | null = null;
	private opened = false;
	private domReady = false;
	private renderToken = 0;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly host: FallbackBrowserHost,
	) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TYPE_BROWSER;
	}

	getDisplayText(): string {
		return this.pageTitle || fallbackTabTitle(this.currentUrl);
	}

	getIcon(): string {
		return "globe";
	}

	getState(): Record<string, unknown> {
		return this.currentUrl ? { url: this.currentUrl } : {};
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const candidate = typeof (state as { url?: unknown } | null)?.url === "string" ? (state as { url: string }).url : "";
		const valid = parseOpenableUrl(candidate);
		if (valid) {
			this.currentUrl = valid;
			this.pageTitle = "";
		}
		await super.setState(state, result);
		if (this.opened && valid) {
			await this.loadInWebview(valid);
		}
	}

	async onOpen(): Promise<void> {
		this.opened = true;
		this.contentEl.empty();
		this.contentEl.addClass("fit-browser");
		this.buildToolbar();
		if (this.currentUrl) {
			await this.loadInWebview(this.currentUrl);
		}
	}

	async onClose(): Promise<void> {
		this.opened = false;
		this.renderToken++;
		this.webviewEl?.remove();
		this.webviewEl = null;
		this.domReady = false;
		this.contentEl.empty();
	}

	private buildToolbar(): void {
		const bar = this.contentEl.createDiv({ cls: "fit-browser-toolbar" });

		this.backBtnEl = bar.createEl("button", {
			cls: "clickable-icon fit-browser-nav",
			attr: { type: "button", "aria-label": "Back" },
		});
		this.backBtnEl.disabled = true;
		setIcon(this.backBtnEl, "arrow-left");
		this.backBtnEl.addEventListener("click", () => {
			if (!this.domReady) return;
			try {
				this.webviewEl?.goBack?.();
			} catch {
				// ignore if webview not ready
			}
		});

		this.forwardBtnEl = bar.createEl("button", {
			cls: "clickable-icon fit-browser-nav",
			attr: { type: "button", "aria-label": "Forward" },
		});
		this.forwardBtnEl.disabled = true;
		setIcon(this.forwardBtnEl, "arrow-right");
		this.forwardBtnEl.addEventListener("click", () => {
			if (!this.domReady) return;
			try {
				this.webviewEl?.goForward?.();
			} catch {
				// ignore if webview not ready
			}
		});

		const reloadBtn = bar.createEl("button", {
			cls: "clickable-icon fit-browser-nav",
			attr: { type: "button", "aria-label": "Reload" },
		});
		setIcon(reloadBtn, "rotate-cw");
		reloadBtn.addEventListener("click", () => {
			if (!this.domReady) return;
			try {
				this.webviewEl?.reload?.();
			} catch {
				// ignore if webview not ready
			}
		});

		this.urlInputEl = bar.createEl("input", {
			type: "url",
			cls: "fit-browser-url",
			attr: { "aria-label": "Address", placeholder: "https://" },
		});
		this.urlInputEl.value = this.currentUrl;
		this.urlInputEl.addEventListener("keydown", (event) => {
			if (event.key !== "Enter") return;
			const raw = this.urlInputEl?.value.trim() ?? "";
			const next = parseOpenableUrl(raw.includes("://") ? raw : `https://${raw}`);
			if (!next) {
				new Notice("Enter a valid http:// or https:// URL.");
				return;
			}
			void this.loadInWebview(next);
		});

		const externalBtn = bar.createEl("button", {
			cls: "clickable-icon fit-browser-nav",
			attr: { type: "button", "aria-label": "Open in external browser", title: "Open in external browser" },
		});
		setIcon(externalBtn, "external-link");
		externalBtn.addEventListener("click", () => {
			if (this.currentUrl) this.host.openExternal(this.currentUrl);
		});
	}

	private syncNavState(): void {
		if (!this.domReady || !this.webviewEl) {
			if (this.backBtnEl) this.backBtnEl.disabled = true;
			if (this.forwardBtnEl) this.forwardBtnEl.disabled = true;
			return;
		}
		try {
			if (this.backBtnEl) this.backBtnEl.disabled = !this.webviewEl.canGoBack?.();
			if (this.forwardBtnEl) this.forwardBtnEl.disabled = !this.webviewEl.canGoForward?.();
		} catch {
			// ignore Electron webview readiness races
		}
	}

	private updateHeaderTitle(): void {
		(this.leaf as unknown as { updateHeader?(): void }).updateHeader?.();
	}

	private async loadInWebview(url: string): Promise<void> {
		const token = ++this.renderToken;
		this.currentUrl = url;
		if (this.urlInputEl) this.urlInputEl.value = url;
		this.updateHeaderTitle();

		const partition = this.host.fallbackPartition();
		await this.host.preparePartition(partition);
		if (token !== this.renderToken) return;

		if (this.webviewEl && this.webviewEl.getAttribute?.("partition") === partition && this.domReady) {
			try {
				await this.webviewEl.loadURL?.(url);
				return;
			} catch {
				// Recreate webview if loadURL failed.
			}
		}

		this.webviewEl?.remove();
		this.domReady = false;
		const webview = document.createElement("webview") as HTMLElement & WebViewElementLike;
		webview.setAttribute("partition", partition);
		webview.setAttribute("webpreferences", "contextIsolation=yes,nodeIntegration=no,sandbox=yes");
		const ua = browserUserAgent();
		if (ua) webview.setAttribute("useragent", ua);
		webview.setAttribute("src", url);
		webview.classList.add("fit-browser-webview");

		const onNavigate = (event: Event) => {
			const nextUrl = (event as Event & { url?: unknown }).url;
			if (typeof nextUrl === "string" && nextUrl !== "") {
				this.currentUrl = nextUrl;
				if (this.urlInputEl) this.urlInputEl.value = nextUrl;
				this.updateHeaderTitle();
			}
			this.syncNavState();
		};
		webview.addEventListener("dom-ready", () => {
			this.domReady = true;
			this.syncNavState();
		});
		webview.addEventListener("did-navigate", onNavigate);
		webview.addEventListener("did-navigate-in-page", onNavigate);
		webview.addEventListener("page-title-updated", (event) => {
			const title = (event as Event & { title?: unknown }).title;
			if (typeof title === "string" && title.trim() !== "") {
				this.pageTitle = title.trim();
				this.updateHeaderTitle();
			}
		});

		this.webviewEl = webview;
		this.contentEl.appendChild(webview);
	}
}

/**
 * Coordinates opening links inside Obsidian's native Web Viewer (or the fallback embedded tab)
 * after syncing FIT Tracker's presaved authentication cookies into its Electron partition.
 */
export class ObsidianBrowser {
	private readonly syncedVutCookies = new Map<string, { partition: string; url: string; name: string }>();
	private readonly usedFallbackPartitions = new Set<string>();
	private fallbackRegistered = false;

	constructor(
		private readonly app: App,
		private readonly deps: ObsidianBrowserDeps = {},
	) {}

	/** Register the fallback embedded browser view on the plugin. */
	register(plugin: Plugin): void {
		if (this.fallbackRegistered) return;
		this.fallbackRegistered = true;
		plugin.registerView(
			VIEW_TYPE_BROWSER,
			(leaf: WorkspaceLeaf) =>
				new FitBrowserView(leaf, {
					fallbackPartition: () => this.fallbackPartition(),
					preparePartition: async (partition) => {
						const [moodleCookies, siteCookies] = await this.collectAuthCookies();
						await this.syncCookiesToPartition(partition, moodleCookies, siteCookies, true);
					},
					openExternal: (url) => this.openExternalFallback(url),
				}),
		);
	}

	private getSession(partition: string): BrowserElectronSession | null {
		return this.deps.sessionForPartition
			? this.deps.sessionForPartition(partition)
			: defaultSessionForPartition(partition);
	}

	private nowSeconds(): number {
		return this.deps.nowSeconds ? this.deps.nowSeconds() : Date.now() / 1000;
	}

	private openExternalFallback(url: string): void {
		if (this.deps.openExternalFallback) this.deps.openExternalFallback(url);
		else window.open(url);
	}

	private fallbackPartition(): string {
		return this.deps.rememberDevice?.() === false ? FALLBACK_TEMP_PARTITION : FALLBACK_PERSIST_PARTITION;
	}

	private async collectAuthCookies(): Promise<[ElectronCookie[], ElectronCookie[]]> {
		return Promise.all([
			Promise.resolve()
				.then(() => this.deps.moodleCookies?.() ?? [])
				.catch(() => [] as ElectronCookie[]),
			Promise.resolve()
				.then(() => this.deps.siteCookies?.() ?? [])
				.catch(() => [] as ElectronCookie[]),
		]);
	}

	/** Syncs presaved auth cookies into `partition`; returns how many cookies were written. */
	async syncCookiesToPartition(
		partition: string,
		moodleCookies: readonly ElectronCookie[],
		siteCookies: readonly ElectronCookie[],
		isFallback = false,
	): Promise<number> {
		const target = this.getSession(partition);
		if (!target) return 0;
		if (isFallback) {
			this.usedFallbackPartitions.add(partition);
			try {
				target.setPermissionRequestHandler?.((_contents, _permission, callback) => callback(false));
			} catch {
				// ignore if Electron session does not allow overriding handler
			}
		}
		if (moodleCookies.length === 0 && siteCookies.length === 0) return 0;

		const existing = await target.cookies.get({}).catch(() => [] as ElectronCookie[]);
		const plan = selectBrowserCookies({
			moodleCookies,
			siteCookies,
			existingTargetCookies: existing,
			nowSeconds: this.nowSeconds(),
		});
		if (plan.length === 0) return 0;

		let written = 0;
		for (const item of plan) {
			try {
				await target.cookies.set(item.details);
				written++;
				if (item.isVut) {
					this.syncedVutCookies.set(`${partition}\0${item.details.url}\0${item.details.name}`, {
						partition,
						url: item.details.url,
						name: item.details.name,
					});
				}
			} catch {
				// Ignore individual rejected cookies so remaining cookies still sync.
			}
		}
		if (written > 0) {
			await target.cookies.flushStore?.().catch(() => {});
		}
		return written;
	}

	/** Opens `rawUrl` in Obsidian's built-in Web Viewer (or fallback embedded browser tab) with presaved auth. */
	async openUrl(rawUrl: string): Promise<void> {
		const url = parseOpenableUrl(rawUrl);
		if (!url) {
			new Notice("Cannot open invalid link.");
			return;
		}

		if (isWebViewerAvailable(this.app)) {
			const [moodleCookies, siteCookies] = await this.collectAuthCookies();
			const predictedPartition = resolveWebViewerPartition(this.app);
			if (predictedPartition) {
				await this.syncCookiesToPartition(predictedPartition, moodleCookies, siteCookies);
			}
			const leaf = this.app.workspace.getLeaf("tab");
			try {
				await leaf.setViewState({
					type: VIEW_TYPE_WEBVIEWER,
					state: { url, navigate: true },
					active: true,
				});
				if (leaf.view?.getViewType?.() === VIEW_TYPE_WEBVIEWER) {
					await this.app.workspace.revealLeaf(leaf);
					const actualPartition = partitionOfView(leaf.view);
					if (actualPartition && actualPartition !== predictedPartition) {
						const synced = await this.syncCookiesToPartition(actualPartition, moodleCookies, siteCookies);
						if (synced > 0) {
							const webview = findWebViewInView(leaf.view);
							if (typeof webview?.reload === "function") {
								try {
									webview.reload();
								} catch {
									await leaf.setViewState({
										type: VIEW_TYPE_WEBVIEWER,
										state: { url, navigate: true },
										active: true,
									});
								}
							} else {
								await leaf.setViewState({
									type: VIEW_TYPE_WEBVIEWER,
									state: { url, navigate: true },
									active: true,
								});
							}
						}
					}
					return;
				}
				if (await this.openInFallbackLeaf(leaf, url)) return;
				leaf.detach?.();
			} catch {
				try {
					leaf.detach?.();
				} catch {
					// ignore cleanup errors
				}
			}
		} else if (this.fallbackRegistered) {
			const leaf = this.app.workspace.getLeaf("tab");
			try {
				if (await this.openInFallbackLeaf(leaf, url)) return;
				leaf.detach?.();
			} catch {
				try {
					leaf.detach?.();
				} catch {
					// ignore cleanup errors
				}
			}
		}

		this.openExternalFallback(url);
	}

	private async openInFallbackLeaf(leaf: WorkspaceLeaf, url: string): Promise<boolean> {
		if (!this.fallbackRegistered) return false;
		await leaf.setViewState({
			type: VIEW_TYPE_BROWSER,
			state: { url },
			active: true,
		});
		if (leaf.view?.getViewType?.() !== VIEW_TYPE_BROWSER) return false;
		await this.app.workspace.revealLeaf(leaf);
		return true;
	}

	/** Removes VUT auth cookies that FIT Tracker previously synced into Obsidian browser partitions. */
	async clearSyncedAuth(): Promise<void> {
		const touchedPartitions = new Set<string>();
		for (const entry of this.syncedVutCookies.values()) {
			const session = this.getSession(entry.partition);
			if (!session?.cookies.remove) continue;
			try {
				await session.cookies.remove(entry.url, entry.name);
				touchedPartitions.add(entry.partition);
			} catch {
				// Best-effort cleanup.
			}
		}
		this.syncedVutCookies.clear();

		for (const partition of touchedPartitions) {
			await this.getSession(partition)?.cookies.flushStore?.().catch(() => {});
		}
		for (const partition of this.usedFallbackPartitions) {
			const session = this.getSession(partition);
			if (!session) continue;
			try {
				await session.clearStorageData?.();
				await session.clearCache?.();
				await session.cookies.flushStore?.();
			} catch {
				// Best-effort cleanup.
			}
		}
		this.usedFallbackPartitions.clear();
	}
}
