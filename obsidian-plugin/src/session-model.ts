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
