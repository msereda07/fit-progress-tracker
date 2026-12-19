import { Modal } from "obsidian";
import type { App } from "obsidian";
import { BackendError } from "./backend";
import type { Backend } from "./backend";
import { allowedLoginUrl, FIT_LOGIN_URL, FIT_ORIGIN, moodleCookies, MOODLE_ORIGIN, persistentCookie, sessionPayload } from "./session-model";
import type { CookieDetails, ElectronCookie, SessionPayload } from "./session-model";

interface ElectronSession {
	readonly cookies: {
		get(filter: { url?: string }): Promise<ElectronCookie[]>;
		set(details: CookieDetails): Promise<void>;
		flushStore(): Promise<void>;
	};
	clearStorageData(): Promise<void>;
	clearCache(): Promise<void>;
	setPermissionRequestHandler(handler: (contents: unknown, permission: string, callback: (allow: boolean) => void) => void): void;
}

interface ElectronRemote {
	readonly session: { fromPartition(partition: string): ElectronSession };
}

type ConnectionState = "disconnected" | "connecting" | "connected" | "expired" | "error";

export class MoodleConnection {
	state: ConnectionState = "disconnected";
	message = "Not connected";
	private readonly listeners = new Set<() => void>();
	private readonly disconnectListeners = new Set<() => Promise<void> | void>();
	private modal: Modal | null = null;
	private remember: boolean;

	constructor(
		private readonly app: App,
		private readonly backend: () => Backend,
		remember: boolean,
		private readonly saveRemember: (remember: boolean) => Promise<void>,
	) {
		this.remember = remember;
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	onDisconnect(listener: () => Promise<void> | void): () => void {
		this.disconnectListeners.add(listener);
		return () => this.disconnectListeners.delete(listener);
	}

	private update(state: ConnectionState, message: string): void {
		this.state = state;
		this.message = message;
		for (const listener of this.listeners) listener();
	}

	private session(remember = this.remember): ElectronSession {
		// Obsidian desktop supplies this Electron API at the renderer boundary.
		const remote: ElectronRemote = require("@electron/remote");
		const session = remote.session.fromPartition(remember ? "persist:fpt-moodle" : "fpt-moodle-temp");
		session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
		return session;
	}

	async payload(): Promise<SessionPayload> {
		return sessionPayload(await this.cookies(this.session()));
	}

	/** Presaved Moodle and FIT website cookies for authenticated browsing, or empty when expired. */
	async authCookies(): Promise<ElectronCookie[]> {
		if (this.state === "expired") return [];
		try {
			return moodleCookies(await this.session().cookies.get({}));
		} catch {
			return [];
		}
	}

	/** Moodle and FIT website cookies of the login partition. */
	private async cookies(session: ElectronSession): Promise<ElectronCookie[]> {
		return [
			...(await session.cookies.get({ url: `${MOODLE_ORIGIN}/` })),
			...(await session.cookies.get({ url: `${FIT_ORIGIN}/` })),
		];
	}

	async restore(): Promise<void> {
		if (!this.remember) return;
		try {
			const payload = await this.payload();
			if (payload.cookies.length === 0) return;
			const checked = await this.backend().sessionCheck(payload);
			if (!checked.authenticated) throw new BackendError("auth_expired", "Session expired", "session-check");
			this.update("connected", "Session restored");
		} catch (error) {
			this.failed(error);
		}
	}

	expired(): void {
		this.update("expired", "Session expired. Reconnect to Moodle.");
	}

	private failed(error: unknown): void {
		if (error instanceof BackendError && error.code === "auth_expired") {
			this.expired();
		} else {
			this.update("error", error instanceof Error ? error.message : "Moodle connection failed");
		}
	}

	async connect(remember: boolean): Promise<void> {
		if (this.modal) return;
		try {
			if (!remember) {
				await this.session(true).clearStorageData();
				await this.session(true).cookies.flushStore();
			}
			this.remember = remember;
			await this.saveRemember(remember);
			const session = this.session();
			this.update("connecting", "Complete VUT sign-in in the login window");
			const modal = new Modal(this.app);
			this.modal = modal;
			modal.titleEl.setText("Log in to Moodle");
			modal.modalEl.addClass("fit-login-modal");
			const status = modal.contentEl.createEl("p", { text: "Complete VUT SSO here. FIT Tracker does not read your password." });
			const webview = document.createElement("webview");
			webview.setAttribute("partition", remember ? "persist:fpt-moodle" : "fpt-moodle-temp");
			webview.setAttribute("webpreferences", "contextIsolation=yes,nodeIntegration=no,sandbox=yes");
			webview.setAttribute("src", `${MOODLE_ORIGIN}/my/`);
			webview.classList.add("fit-login-webview");
			let checking = false;
			let connected = false;
			let closed = false;
			// After Moodle: FIT website sign-in, so course files under its /private/ download too.
			const finishFit = async (): Promise<void> => {
				try {
					if (remember) await this.persistSessionCookies(session);
					await session.cookies.flushStore();
					modal.close();
				} catch (error) {
					status.setText(error instanceof Error ? error.message : "Could not save the FIT website login");
				}
			};
			webview.addEventListener("will-navigate", (event) => {
				if ("url" in event && typeof event.url === "string" && !allowedLoginUrl(event.url)) {
					event.preventDefault();
					webview.remove();
					status.setText("Login navigation left the supported VUT hosts. Close this window and retry.");
				}
			});
			webview.addEventListener("did-stop-loading", () => {
				if (checking || closed) return;
				if (!("getURL" in webview) || typeof webview.getURL !== "function") return;
				const currentUrl: unknown = webview.getURL();
				if (typeof currentUrl !== "string") return;
				if (connected) {
					if (currentUrl.startsWith(`${FIT_ORIGIN}/`) && !new URL(currentUrl).pathname.startsWith("/login/")) {
						checking = true;
						void finishFit();
					}
					return;
				}
				if (!currentUrl.startsWith(`${MOODLE_ORIGIN}/`)) return;
				const path = new URL(currentUrl).pathname;
				if (path.startsWith("/login/") || path.startsWith("/auth/")) return;
				checking = true;
				void (async () => {
					try {
						const payload = await this.payload();
						if (payload.cookies.length === 0) return;
						const result = await this.backend().sessionCheck(payload);
						if (closed || !result.authenticated) return;
						if (remember) await this.persistSessionCookies(session);
						await session.cookies.flushStore();
						connected = true;
						this.update("connected", remember ? "Connected - session saved on this device" : "Connected for this app session");
						status.setText("Moodle connected. Signing in to the FIT website for course files - close this window to skip.");
						webview.setAttribute("src", FIT_LOGIN_URL);
					} catch (error) {
						if (!(error instanceof BackendError && error.code === "auth_expired")) {
							status.setText(error instanceof Error ? error.message : "Could not verify Moodle login");
						}
					} finally {
						checking = false;
					}
				})();
			});
			modal.onClose = () => {
				closed = true;
				webview.remove();
				this.modal = null;
				if (!connected) this.update("disconnected", "Login cancelled");
			};
			modal.contentEl.appendChild(webview);
			modal.open();
		} catch (error) {
			this.modal?.close();
			this.modal = null;
			this.failed(error);
		}
	}

	/** Moodle's login cookies are session-only; keep them across restarts while remember is on. */
	private async persistSessionCookies(session: ElectronSession): Promise<void> {
		const now = Date.now() / 1000;
		for (const cookie of await this.cookies(session)) {
			const details = persistentCookie(cookie, now);
			if (details) await session.cookies.set(details);
		}
	}

	async disconnect(): Promise<void> {
		this.modal?.close();
		try {
			for (const remember of [true, false]) {
				const session = this.session(remember);
				await session.clearStorageData();
				await session.clearCache();
				await session.cookies.flushStore();
				if ((await session.cookies.get({})).length !== 0) {
					throw new BackendError("failed", "Moodle session could not be cleared", "disconnect");
				}
			}
			for (const listener of this.disconnectListeners) {
				try {
					await listener();
				} catch {
					// Best-effort cleanup of synced browser cookies must not block disconnect.
				}
			}
			this.update("disconnected", "Disconnected; local Moodle session cleared");
		} catch (error) {
			this.failed(error);
		}
	}

	dispose(): void {
		this.modal?.close();
		this.listeners.clear();
		this.disconnectListeners.clear();
	}
}
