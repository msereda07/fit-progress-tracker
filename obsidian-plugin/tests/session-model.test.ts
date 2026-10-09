import { expect, it } from "vitest";
import { allowedLoginUrl, sessionPayload } from "../src/session-model";
import type { ElectronCookie } from "../src/session-model";

it("exports only Moodle cookies and retains HttpOnly session semantics", () => {
	const base: ElectronCookie = {
		name: "MoodleSession", value: "fixture-only", domain: "moodle.vut.cz",
		path: "/", secure: true, httpOnly: true, session: true, sameSite: "lax",
	};
	const payload = sessionPayload([
		base,
		{ ...base, domain: "id.vut.cz" },
		{ ...base, domain: "moodle.vut.cz.attacker.invalid" },
		{ ...base, domain: ".moodle.vut.cz", session: false, expirationDate: 2000000000, sameSite: "strict" },
	]);
	expect(payload.cookies).toHaveLength(2);
	expect(payload.cookies[0]).toMatchObject({ httpOnly: true, session: true, expires: -1, sameSite: "Lax" });
	expect(payload.cookies[1]).toMatchObject({ session: false, expires: 2000000000, sameSite: "Strict" });
	expect(JSON.stringify(payload)).not.toContain("id.vut.cz");
});

it("keeps login navigation on the allowed HTTPS hosts", () => {
	expect(allowedLoginUrl("https://id.vut.cz/login")).toBe(true);
	expect(allowedLoginUrl("https://moodle.vut.cz/my/")).toBe(true);
	expect(allowedLoginUrl("http://id.vut.cz/login")).toBe(false);
	expect(allowedLoginUrl("https://id.vut.cz.attacker.invalid/")).toBe(false);
	expect(allowedLoginUrl("file:///etc/passwd")).toBe(false);
});
