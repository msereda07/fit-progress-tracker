import { CookieJar } from "tough-cookie";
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
	for (const c of cookies as unknown[]) {
		const domain = jget(c, "domain");
		if (typeof domain !== "string") throw invalid();
		if (!domains.includes(domain) || jhas(c, "partitionKey")) continue;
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
		if (!session && expires <= now) continue;
		const covered = urls.some(
			(u) =>
				u.pathname === path ||
				(u.pathname.startsWith(path) && (path.endsWith("/") || u.pathname.charAt(path.length) === "/")),
		);
		if (!covered) continue;
		let header = `${name}=${value}; Path=${path}`;
		if (domain.startsWith(".")) header += `; Domain=${domain.slice(1)}`;
		if (!session) {
			const seconds = Math.floor(expires - now);
			if (!(seconds >= 1 && seconds <= 2 ** 63)) continue;
			header += `; Max-Age=${seconds >= 2 ** 63 ? "9223372036854775807" : BigInt(seconds).toString()}`;
		}
		if (secure) header += "; Secure";
		if (httpOnly) header += "; HttpOnly";
		if (jhas(c, "sameSite")) {
			const same = jget(c, "sameSite");
			if (same !== "Strict" && same !== "Lax" && same !== "None") throw invalid();
			header += `; SameSite=${same}`;
		}
		try {
			jar.setCookieSync(header, origin);
		} catch {
			// a cookie the store refuses is dropped, as in the Rust store
		}
		added++;
	}
	return { jar, added };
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
