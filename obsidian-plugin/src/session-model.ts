export const MOODLE_ORIGIN = "https://moodle.vut.cz";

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
 * "Remember this device": a session-only moodle.vut.cz cookie re-saved with an expiry so it
 * survives an Obsidian restart. Other hosts and already-persistent cookies are left alone.
 */
export function persistentCookie(cookie: ElectronCookie, nowSeconds: number): CookieDetails | null {
	const moodle = cookie.domain === "moodle.vut.cz" || cookie.domain === ".moodle.vut.cz";
	if (!moodle || !cookie.session) return null;
	return {
		url: `${MOODLE_ORIGIN}${cookie.path}`,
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
			.filter((cookie) => cookie.domain === "moodle.vut.cz" || cookie.domain === ".moodle.vut.cz")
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
		return url.protocol === "https:" && ["moodle.vut.cz", "id.vut.cz", "www.vut.cz"].includes(url.hostname);
	} catch {
		return false;
	}
}
