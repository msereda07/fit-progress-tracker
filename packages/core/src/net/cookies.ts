import { CookieJar } from "tough-cookie";
import { isVutHost } from "../shared/sign-in";
import { LiveError } from "./errors";
import { FIT, MOODLE } from "./http";
import { cleanUrl, hasFragment } from "./urls";
import { CONTROL, jget, jhas } from "./util";

/** Port of `validate_cookie_urls`: 1 to 200 clean URLs on exactly `origin`. */
export function validateCookieUrls(urls: readonly URL[], origin: string): void {
	if (
		urls.length === 0 ||
		urls.length > 200 ||
		urls.some((u) => u.origin !== origin || hasFragment(u) || cleanUrl(origin, u.href) !== u.href)
	) {
		throw new LiveError("cookies", "invalid-urls");
	}
}

const TOKEN_CHARS = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/;

function invalid(): LiveError {
	return new LiveError("cookies", "invalid-cookie");
}

/**
 * Port of `site_cookie_jar`: validates CDP- or plugin-shaped cookies and keeps the unexpired ones of the allowed
 * domains whose path covers a request URL. Errors name the class of problem, never a cookie value.
 * `now` is in seconds since the epoch.
 */
export function siteCookieJar(
	cookies: unknown,
	urls: readonly URL[],
	now: number,
	origin: string,
	domains: readonly string[],
): { jar: CookieJar; added: number } {
	validateCookieUrls(urls, origin);
	if (!Array.isArray(cookies) || cookies.length > 1000) throw new LiveError("cookies", "invalid-response");
	const jar = new CookieJar();
	let added = 0;
	const covers = (path: string): boolean =>
		urls.some(
			(u) => u.pathname === path || (u.pathname.startsWith(path) && (path.endsWith("/") || u.pathname.charAt(path.length) === "/")),
		);
	for (const c of cookies as unknown[]) {
		const domain = jget(c, "domain");
		if (typeof domain !== "string") throw invalid();
		if (!domains.includes(domain) || jhas(c, "partitionKey")) continue;
		const header = cookieHeader(c, domain, now, covers);
		if (header === null) continue;
		try {
			jar.setCookieSync(header, origin);
		} catch {
			// a cookie the store refuses is dropped, as in the Rust store
		}
		added++;
	}
	return { jar, added };
}

/**
 * Cookies of third-party sites the user signed in to in the plugin's sign-in tab (Google, ...), validated like the
 * Moodle ones. VUT hosts are skipped: their sessions travel only in the Moodle and FIT jars. Each cookie is stored
 * for its own domain, so the jar sends it nowhere else.
 */
export function otherSiteCookieJar(cookies: unknown, now: number): CookieJar {
	if (!Array.isArray(cookies) || cookies.length > 1000) throw new LiveError("cookies", "invalid-response");
	const jar = new CookieJar();
	for (const c of cookies as unknown[]) {
		const domain = jget(c, "domain");
		if (typeof domain !== "string") throw invalid();
		const host = domain.startsWith(".") ? domain.slice(1) : domain;
		if (host === "" || isVutHost(host) || jhas(c, "partitionKey")) continue;
		const header = cookieHeader(c, domain, now, () => true);
		if (header === null) continue;
		try {
			jar.setCookieSync(header, `https://${host}/`);
		} catch {
			// a cookie the store refuses (bad domain) is dropped
		}
	}
	return jar;
}

/**
 * One validated cookie as a Set-Cookie header, or null when it expired or `covers` rejects its path. Throws
 * `cookies: invalid-cookie` without quoting the value.
 */
function cookieHeader(c: unknown, domain: string, now: number, covers: (path: string) => boolean): string | null {
	const name = jget(c, "name");
	const value = jget(c, "value");
	const path = jget(c, "path");
	const session = jget(c, "session");
	const expires = jget(c, "expires");
	const secure = jget(c, "secure");
	const httpOnly = jget(c, "httpOnly");
	if (
		typeof name !== "string" ||
		typeof value !== "string" ||
		typeof path !== "string" ||
		typeof session !== "boolean" ||
		typeof expires !== "number" ||
		!Number.isFinite(expires) ||
		typeof secure !== "boolean" ||
		typeof httpOnly !== "boolean"
	) {
		throw invalid();
	}
	if (
		!TOKEN_CHARS.test(name) ||
		/[\u0000-\u0020\u007f-\uffff",;\\]/.test(value) ||
		!path.startsWith("/") ||
		CONTROL.test(path) ||
		/[;"\\]/.test(path)
	) {
		throw invalid();
	}
	if (!session && expires <= now) return null;
	if (!covers(path)) return null;
	let header = `${name}=${value}; Path=${path}`;
	if (domain.startsWith(".")) header += `; Domain=${domain.slice(1)}`;
	if (!session) {
		const seconds = Math.floor(expires - now);
		if (!(seconds >= 1 && seconds <= 2 ** 63)) return null;
		header += `; Max-Age=${seconds >= 2 ** 63 ? "9223372036854775807" : BigInt(seconds).toString()}`;
	}
	if (secure) header += "; Secure";
	if (httpOnly) header += "; HttpOnly";
	if (jhas(c, "sameSite")) {
		const same = jget(c, "sameSite");
		if (same !== "Strict" && same !== "Lax" && same !== "None") throw invalid();
		header += `; SameSite=${same}`;
	}
	return header;
}

/** Validates CDP- or plugin-shaped cookies; keeps only unexpired `moodle.vut.cz` ones. */
export function cookieJar(cookies: unknown, urls: readonly URL[], now: number): CookieJar {
	const { jar, added } = siteCookieJar(cookies, urls, now, MOODLE, ["moodle.vut.cz", ".moodle.vut.cz"]);
	if (added === 0) throw new LiveError("cookies", "missing-moodle-cookies");
	return jar;
}

/** The same validation for FIT website cookies (`/`-scoped `www.fit.vut.cz` ones); the jar is empty when there are none. */
export function fitCookieJar(cookies: unknown, now: number): CookieJar {
	return siteCookieJar(cookies, [new URL(`${FIT}/`)], now, FIT, ["www.fit.vut.cz", ".www.fit.vut.cz", ".fit.vut.cz"]).jar;
}
