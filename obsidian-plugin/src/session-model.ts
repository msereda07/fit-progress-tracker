import { isSignInUrl, isVutHost } from "../../packages/core/src/shared/sign-in";
import type { ImportEvent } from "./contract";

export const MOODLE_ORIGIN = "https://moodle.vut.cz";
/** FIT website; course files under `/private/` need its own VUT SSO session. */
export const FIT_ORIGIN = "https://www.fit.vut.cz";
/** FIT website sign-in; with a fresh VUT SSO session it completes without a prompt. */
export const FIT_LOGIN_URL = `${FIT_ORIGIN}/login/?referer=${encodeURIComponent(`${FIT_ORIGIN}/`)}`;

/** Origin whose session a cookie belongs to; null for every other host. */
function cookieOrigin(domain: string): string | null {
	if (domain === "moodle.vut.cz" || domain === ".moodle.vut.cz") return MOODLE_ORIGIN;
	if (domain === "www.fit.vut.cz" || domain === ".www.fit.vut.cz" || domain === ".fit.vut.cz") return FIT_ORIGIN;
	return null;
}

export interface ElectronCookie {
	readonly name: string;
	readonly value: string;
	readonly domain: string;
	readonly path: string;
	readonly secure: boolean;
	readonly httpOnly: boolean;
	readonly session: boolean;
	readonly expirationDate?: number;
	readonly sameSite?: string;
	readonly hostOnly?: boolean;
}

/** Upper bound for a remembered Moodle session; Moodle may expire it sooner server-side. */
export const REMEMBER_SECONDS = 7 * 24 * 60 * 60;

export interface CookieDetails {
	readonly url: string;
	readonly name: string;
	readonly value: string;
	readonly path: string;
	readonly secure: boolean;
	readonly httpOnly: boolean;
	readonly expirationDate: number;
	readonly domain?: string;
	readonly sameSite?: string;
}

/**
 * "Remember this device": a session-only moodle.vut.cz or FIT website cookie re-saved with an
 * expiry so it survives an Obsidian restart. Other hosts and already-persistent cookies are left alone.
 */
export function persistentCookie(cookie: ElectronCookie, nowSeconds: number): CookieDetails | null {
	const origin = cookieOrigin(cookie.domain);
	if (!origin || !cookie.session) return null;
	return {
		url: `${origin}${cookie.path}`,
		name: cookie.name,
		value: cookie.value,
		path: cookie.path,
		secure: cookie.secure,
		httpOnly: cookie.httpOnly,
		expirationDate: Math.floor(nowSeconds) + REMEMBER_SECONDS,
		...(cookie.hostOnly ? {} : { domain: cookie.domain }),
		...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
	};
}

export interface SessionPayload {
	readonly v: 1;
	readonly origin: typeof MOODLE_ORIGIN;
	readonly cookies: ReadonlyArray<{
		readonly name: string;
		readonly value: string;
		readonly domain: string;
		readonly path: string;
		readonly secure: boolean;
		readonly httpOnly: boolean;
		readonly session: boolean;
		readonly expires: number;
		readonly sameSite?: "Lax" | "Strict" | "None";
	}>;
}

function payloadCookie(cookie: ElectronCookie): SessionPayload["cookies"][number] {
	return {
		name: cookie.name,
		value: cookie.value,
		domain: cookie.domain,
		path: cookie.path,
		secure: cookie.secure,
		httpOnly: cookie.httpOnly,
		session: cookie.session,
		expires: cookie.expirationDate ?? -1,
		...(cookie.sameSite === "lax" ? { sameSite: "Lax" as const } : {}),
		...(cookie.sameSite === "strict" ? { sameSite: "Strict" as const } : {}),
		...(cookie.sameSite === "no_restriction" ? { sameSite: "None" as const } : {}),
	};
}

/** Moodle and FIT website cookies only (never id.vut.cz or other VUT hosts). */
export function moodleCookies(cookies: readonly ElectronCookie[]): ElectronCookie[] {
	return cookies.filter((cookie) => cookieOrigin(cookie.domain) !== null);
}

export function sessionPayload(cookies: readonly ElectronCookie[]): SessionPayload {
	return {
		v: 1,
		origin: MOODLE_ORIGIN,
		cookies: moodleCookies(cookies).map(payloadCookie),
	};
}

/** Cookies of the sign-in tab's partition without VUT ones, which travel only with the Moodle connection. */
export function siteCookies(cookies: readonly ElectronCookie[]): ElectronCookie[] {
	return cookies.filter((cookie) => {
		const host = cookie.domain.startsWith(".") ? cookie.domain.slice(1) : cookie.domain;
		return host !== "" && !isVutHost(host);
	});
}

/** `payload` plus the third-party site cookies; null when there is nothing to send at all. */
export function withSiteCookies(payload: SessionPayload | null, cookies: readonly ElectronCookie[]): SessionPayload | null {
	const sites = siteCookies(cookies).map(payloadCookie);
	if (sites.length === 0) return payload;
	return { v: 1, origin: MOODLE_ORIGIN, cookies: [...(payload?.cookies ?? []), ...sites] };
}

export interface SignInRequest {
	/** Third-party sign-in host, e.g. accounts.google.com. */
	readonly host: string;
	/** Sign-in page to open: the one the first blocked link was redirected to (it continues to that link). */
	readonly start: string;
	readonly links: ReadonlyArray<{ readonly url: string; readonly title: string }>;
}

/** Links of an import that a third-party sign-in blocked, one request per sign-in host. */
export function signInRequests(events: readonly ImportEvent[]): SignInRequest[] {
	const requests = new Map<string, { host: string; start: string; links: { url: string; title: string }[] }>();
	for (const event of events) {
		if (event.event !== "file" || event.outcome !== "failed" || event.sign_in === undefined) continue;
		let url: URL;
		try {
			url = new URL(event.sign_in);
		} catch {
			continue;
		}
		if (url.protocol !== "https:" || !isSignInUrl(url)) continue;
		const request = requests.get(url.hostname) ?? { host: url.hostname, start: url.href, links: [] };
		if (!request.links.some((link) => link.url === event.source_id)) request.links.push({ url: event.source_id, title: event.title });
		requests.set(url.hostname, request);
	}
	return [...requests.values()];
}

/**
 * Progress of the sign-in tab: complete once a navigation leaves the sign-in host after it was visited (the site
 * continues to the blocked link). A download that starts counts as complete too (see the view).
 */
export class SignInProgress {
	private signingIn = false;

	/** Feeds the URL of a finished main-frame navigation; true when the sign-in is complete. */
	navigated(input: string): boolean {
		let url: URL;
		try {
			url = new URL(input);
		} catch {
			return false;
		}
		if (isSignInUrl(url)) {
			this.signingIn = true;
			return false;
		}
		return this.signingIn && (url.protocol === "https:" || url.protocol === "http:");
	}
}

export function allowedLoginUrl(input: string): boolean {
	try {
		const url = new URL(input);
		return url.protocol === "https:" && ["moodle.vut.cz", "id.vut.cz", "www.vut.cz", "www.fit.vut.cz"].includes(url.hostname);
	} catch {
		return false;
	}
}
