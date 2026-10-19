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

export function sessionPayload(cookies: readonly ElectronCookie[]): SessionPayload {
	return {
		v: 1,
		origin: MOODLE_ORIGIN,
		cookies: cookies
			.filter((cookie) => cookieOrigin(cookie.domain) !== null)
			.map((cookie) => ({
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
			})),
	};
}

export function allowedLoginUrl(input: string): boolean {
	try {
		const url = new URL(input);
		return url.protocol === "https:" && ["moodle.vut.cz", "id.vut.cz", "www.vut.cz", "www.fit.vut.cz"].includes(url.hostname);
	} catch {
		return false;
	}
}
