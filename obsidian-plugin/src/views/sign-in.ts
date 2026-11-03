// Sign-in tab for downloads blocked by a third-party login (Google, Microsoft). It shows what is waiting, lets the
// user sign in on the real site in a web view with its own cookie partition (never the Moodle one), and closes once
// the site continues to the blocked link. The import then retries with that partition's cookies.

import { ItemView } from "obsidian";
import type { Plugin, WorkspaceLeaf } from "obsidian";
import { SignInProgress } from "../session-model";
import type { ElectronCookie, SignInRequest } from "../session-model";

export const VIEW_TYPE_SIGN_IN = "fit-tracker-sign-in";
const PARTITION = "persist:fpt-sites";

interface DownloadItem {
	cancel(): void;
}
type DownloadListener = (event: unknown, item: DownloadItem) => void;

interface SitesSession {
	readonly cookies: { get(filter: Record<string, never>): Promise<ElectronCookie[]> };
	setPermissionRequestHandler(handler: (contents: unknown, permission: string, callback: (allow: boolean) => void) => void): void;
	on(event: "will-download", listener: DownloadListener): void;
	removeListener(event: "will-download", listener: DownloadListener): void;
}

function sitesSession(): SitesSession {
	// Obsidian desktop supplies this Electron API at the renderer boundary.
	const remote: { session: { fromPartition(partition: string): SitesSession } } = require("@electron/remote");
	const session = remote.session.fromPartition(PARTITION);
	session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
	return session;
}

/** Google refuses to sign in inside browsers it recognises as embedded; present the plain Chrome user agent. */
function browserUserAgent(): string {
	return navigator.userAgent.replace(/ (?:obsidian|Electron)\/\S+/gi, "");
}

class SignInView extends ItemView {
	private host = "";
	private finish: ((done: boolean) => void) | null = null;

	getViewType(): string {
		return VIEW_TYPE_SIGN_IN;
	}

	getDisplayText(): string {
		return this.host === "" ? "Sign in" : `Sign in to ${this.host}`;
	}

	getIcon(): string {
		return "log-in";
	}

	/** Resolves true once the user signed in (or says so), false when skipped or the tab is closed. */
	run(request: SignInRequest, context: string): Promise<boolean> {
		this.host = request.host;
		return new Promise((resolve) => {
			const session = sitesSession();
			const progress = new SignInProgress();
			let closing = false;
			const onDownload: DownloadListener = (_event, item) => {
				// The site went on to the blocked file itself; the import downloads it, not the tab.
				item.cancel();
				settle(true);
			};
			const settle = (done: boolean): void => {
				if (this.finish === null) return;
				this.finish = null;
				session.removeListener("will-download", onDownload);
				resolve(done);
				if (!closing) this.leaf.detach();
			};
			this.finish = (done) => {
				closing = true;
				settle(done);
			};
			session.on("will-download", onDownload);

			const root = this.contentEl;
			root.empty();
			root.addClass("fit-sign-in");
			root.createEl("h3", { text: `Sign in to ${request.host}` });
			const count = request.links.length;
			root.createEl("p", { text: `${context}: ${count} link${count === 1 ? "" : "s"} need your ${request.host} sign-in to download:` });
			const list = root.createEl("ul", { cls: "fit-sign-in-links" });
			for (const link of request.links) list.createEl("li", { text: link.title, attr: { title: link.url } });
			root.createEl("p", {
				cls: "fit-sign-in-hint",
				text: "Sign in below. This tab closes by itself when you are done and the download is retried. FIT Tracker does not read your password.",
			});
			const actions = root.createDiv({ cls: "fit-sign-in-actions" });
			actions.createEl("button", { text: "I've signed in", cls: "mod-cta" }).addEventListener("click", () => settle(true));
			actions.createEl("button", { text: "Skip" }).addEventListener("click", () => settle(false));

			const webview = document.createElement("webview");
			webview.setAttribute("partition", PARTITION);
			webview.setAttribute("webpreferences", "contextIsolation=yes,nodeIntegration=no,sandbox=yes");
			webview.setAttribute("useragent", browserUserAgent());
			webview.setAttribute("src", request.start);
			webview.classList.add("fit-sign-in-webview");
			webview.addEventListener("did-navigate", (event) => {
				const url = (event as Event & { url?: unknown }).url;
				if (typeof url === "string" && progress.navigated(url)) settle(true);
			});
			root.appendChild(webview);
		});
	}

	async onClose(): Promise<void> {
		this.finish?.(false);
		this.contentEl.empty();
	}
}

export class SiteSignIn {
	constructor(private readonly plugin: Plugin) {
		plugin.registerView(VIEW_TYPE_SIGN_IN, (leaf: WorkspaceLeaf) => new SignInView(leaf));
	}

	async signIn(request: SignInRequest, context: string): Promise<boolean> {
		const leaf = this.plugin.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TYPE_SIGN_IN, active: true });
		if (!(leaf.view instanceof SignInView)) {
			leaf.detach();
			return false;
		}
		return leaf.view.run(request, context);
	}

	/** Every cookie of the sign-in partition; the caller drops VUT ones (`siteCookies`). */
	cookies(): Promise<ElectronCookie[]> {
		return sitesSession().cookies.get({});
	}
}
