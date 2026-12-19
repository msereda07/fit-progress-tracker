// Pure URL validation and Electron cookie sync logic for opening links in Obsidian's browser.
// Must not import "obsidian": unit-tested directly in Node.

import { moodleCookies as filterMoodleCookies, siteCookies as filterSiteCookies } from "./session-model";
import type { ElectronCookie } from "./session-model";

export interface BrowserCookieSetDetails {
	readonly url: string;
	readonly name: string;
	readonly value: string;
	readonly path: string;
	readonly secure: boolean;
	readonly httpOnly: boolean;
	readonly domain?: string;
	readonly expirationDate?: number;
	readonly sameSite?: "lax" | "strict" | "no_restriction";
}

export interface SyncCookiePlan {
	readonly details: BrowserCookieSetDetails;
	/** True for Moodle/FIT cookies synced from FIT Tracker so Disconnect can clear them. */
	readonly isVut: boolean;
}

/** Validates an http/https URL safe to open inside Obsidian's browser; null for anything else. */
export function parseOpenableUrl(raw: string): string | null {
	const trimmed = raw.trim();
	if (trimmed === "") return null;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return null;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
	return parsed.href;
}

/** Short label for a browser tab before the page reports a `<title>`. */
export function fallbackTabTitle(rawUrl: string): string {
	const valid = parseOpenableUrl(rawUrl);
	if (!valid) return "Web browser";
	try {
		return new URL(valid).hostname || "Web browser";
	} catch {
		return "Web browser";
	}
}

export function cookieKey(cookie: Pick<ElectronCookie, "domain" | "path" | "name">): string {
	const domain = cookie.domain.trim().toLowerCase();
	const path = cookie.path && cookie.path.startsWith("/") ? cookie.path : `/${cookie.path || ""}`;
	return `${domain}\0${path}\0${cookie.name}`;
}

function isExpired(cookie: ElectronCookie, nowSeconds: number): boolean {
	return !cookie.session && typeof cookie.expirationDate === "number" && cookie.expirationDate <= nowSeconds;
}

/**
 * Converts a cookie read from an Electron session into `cookies.set(details)` arguments,
 * respecting host-only scope, session vs persistent expiry, SameSite rules, and `__Host-`/`__Secure-` prefixes.
 */
export function cookieSetDetails(cookie: ElectronCookie, nowSeconds: number): BrowserCookieSetDetails | null {
	const rawDomain = cookie.domain.trim();
	const host = rawDomain.startsWith(".") ? rawDomain.slice(1) : rawDomain;
	if (!host || !cookie.name) return null;
	if (isExpired(cookie, nowSeconds)) return null;

	const lowerName = cookie.name.toLowerCase();
	const isHostPrefix = lowerName.startsWith("__host-");
	const isSecurePrefix = lowerName.startsWith("__secure-");
	if ((isHostPrefix || isSecurePrefix) && !cookie.secure) return null;

	const rawPath = cookie.path || "/";
	const path = isHostPrefix ? "/" : rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
	const isHostOnly = cookie.hostOnly === true || isHostPrefix || !rawDomain.startsWith(".");
	const scheme = cookie.secure ? "https" : "http";

	let sameSite: BrowserCookieSetDetails["sameSite"];
	if (cookie.sameSite === "lax" || cookie.sameSite === "strict") {
		sameSite = cookie.sameSite;
	} else if (cookie.sameSite === "no_restriction" && cookie.secure) {
		sameSite = "no_restriction";
	}

	return {
		url: `${scheme}://${host}${path}`,
		name: cookie.name,
		value: cookie.value,
		path,
		secure: cookie.secure,
		httpOnly: cookie.httpOnly,
		...(!isHostOnly ? { domain: rawDomain } : {}),
		...(!cookie.session && typeof cookie.expirationDate === "number" ? { expirationDate: cookie.expirationDate } : {}),
		...(sameSite ? { sameSite } : {}),
	};
}

function sameCookieState(existing: ElectronCookie, candidate: ElectronCookie): boolean {
	if (
		existing.value !== candidate.value ||
		existing.secure !== candidate.secure ||
		existing.httpOnly !== candidate.httpOnly ||
		existing.session !== candidate.session
	) {
		return false;
	}
	if (candidate.session) return true;
	return Math.floor(existing.expirationDate ?? 0) === Math.floor(candidate.expirationDate ?? 0);
}

/**
 * Decides which presaved auth cookies to write into Obsidian's browser Electron partition:
 * - Moodle and FIT cookies overwrite existing entries (replacing unauthenticated guest sessions) unless already identical.
 * - Third-party sign-in cookies fill only cookies not already present in the target partition, avoiding clobbering
 *   any personal login the user already maintains in Obsidian's Web Viewer.
 */
export function selectBrowserCookies(input: {
	moodleCookies: readonly ElectronCookie[];
	siteCookies: readonly ElectronCookie[];
	existingTargetCookies: readonly ElectronCookie[];
	nowSeconds: number;
}): SyncCookiePlan[] {
	const { nowSeconds } = input;
	const existing = new Map<string, ElectronCookie>();
	for (const cookie of input.existingTargetCookies) {
		if (!isExpired(cookie, nowSeconds)) {
			existing.set(cookieKey(cookie), cookie);
		}
	}

	const planned = new Map<string, SyncCookiePlan>();

	for (const cookie of filterMoodleCookies(input.moodleCookies)) {
		const details = cookieSetDetails(cookie, nowSeconds);
		if (!details) continue;
		const key = cookieKey(cookie);
		const current = existing.get(key);
		if (current && sameCookieState(current, cookie)) continue;
		planned.set(key, { details, isVut: true });
	}

	for (const cookie of filterSiteCookies(input.siteCookies)) {
		const details = cookieSetDetails(cookie, nowSeconds);
		if (!details) continue;
		const key = cookieKey(cookie);
		if (planned.has(key) || existing.has(key)) continue;
		planned.set(key, { details, isVut: false });
	}

	return [...planned.values()];
}
