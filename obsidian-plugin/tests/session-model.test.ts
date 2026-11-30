import { expect, it } from "vitest";
import type { FileEvent } from "../src/contract";
import {
	allowedLoginUrl,
	persistentCookie,
	REMEMBER_SECONDS,
	sessionPayload,
	SignInProgress,
	signInRequests,
	withSiteCookies,
} from "../src/session-model";
import type { ElectronCookie } from "../src/session-model";

const failed = (sourceId: string, signIn?: string): FileEvent => ({
	v: 1,
	event: "file",
	phase: "files",
	done: 1,
	total: 1,
	source_id: sourceId,
	title: sourceId.split("/").at(-1) ?? sourceId,
	outcome: "failed",
	code: "login-required",
	message: "page: login-required",
	...(signIn === undefined ? {} : { sign_in: signIn }),
});

it("groups links blocked by a third-party sign-in per sign-in host, ignoring anything else", () => {
	const google = "https://accounts.google.com/ServiceLogin?continue=https://drive.google.com/file/d/1/view";
	const requests = signInRequests([
		failed("https://drive.google.com/file/d/1/view", google),
		failed("https://moodle.vut.cz/mod/url/view.php?id=5", "https://accounts.google.com/v3/signin/identifier"),
		failed("https://drive.google.com/file/d/1/view", google),
		failed("https://teams.example/doc", "https://login.microsoftonline.com/common/oauth2"),
		failed("https://www.fit.vut.cz/private/a.pdf"),
		failed("https://evil.example/x", "https://evil.example/login"),
		failed("https://plain.example/x", "http://accounts.google.com/ServiceLogin"),
		{ ...failed("https://drive.google.com/ok", google), outcome: "downloaded" },
	]);
	expect(requests).toEqual([
		{
			host: "accounts.google.com",
			start: google,
			links: [
				{ url: "https://drive.google.com/file/d/1/view", title: "view" },
				{ url: "https://moodle.vut.cz/mod/url/view.php?id=5", title: "view.php?id=5" },
			],
		},
		{ host: "login.microsoftonline.com", start: "https://login.microsoftonline.com/common/oauth2", links: [{ url: "https://teams.example/doc", title: "doc" }] },
	]);
});

it("adds the sign-in tab's site cookies to the payload but never VUT ones", () => {
	const cookie = (domain: string): ElectronCookie => ({
		name: "SID", value: "fixture-only", domain, path: "/", secure: true, httpOnly: true, session: true,
	});
	const moodle = sessionPayload([cookie("moodle.vut.cz")]);
	const merged = withSiteCookies(moodle, [cookie(".google.com"), cookie(".vut.cz"), cookie("id.vut.cz"), cookie("www.fit.vut.cz")]);
	expect(merged?.cookies.map((c) => c.domain)).toEqual(["moodle.vut.cz", ".google.com"]);
	expect(withSiteCookies(null, [cookie(".google.com")])?.cookies.map((c) => c.domain)).toEqual([".google.com"]);
	expect(withSiteCookies(null, [cookie(".vut.cz")])).toBeNull();
	expect(withSiteCookies(moodle, [])).toBe(moodle);
});

it("finishes a sign-in only after leaving the sign-in host it visited", () => {
	const progress = new SignInProgress();
	expect(progress.navigated("https://drive.google.com/file/d/1/view")).toBe(false);
	expect(progress.navigated("https://accounts.google.com/v3/signin/identifier")).toBe(false);
	expect(progress.navigated("https://accounts.google.com/v3/signin/challenge/pwd")).toBe(false);
	expect(progress.navigated("not a url")).toBe(false);
	expect(progress.navigated("https://drive.google.com/file/d/1/view")).toBe(true);
});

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

it("persists only session-only Moodle cookies, keeping host-only scope and flags", () => {
	const moodle: ElectronCookie = {
		name: "MoodleSession", value: "fixture-only", domain: "moodle.vut.cz", hostOnly: true,
		path: "/", secure: true, httpOnly: true, session: true, sameSite: "lax",
	};
	const details = persistentCookie(moodle, 1000.7);
	expect(details).toEqual({
		url: "https://moodle.vut.cz/", name: "MoodleSession", value: "fixture-only", path: "/",
		secure: true, httpOnly: true, expirationDate: 1000 + REMEMBER_SECONDS, sameSite: "lax",
	});
	expect(persistentCookie({ ...moodle, hostOnly: false, domain: ".moodle.vut.cz" }, 0)?.domain).toBe(".moodle.vut.cz");
	expect(persistentCookie({ ...moodle, domain: "id.vut.cz" }, 0)).toBeNull();
	expect(persistentCookie({ ...moodle, session: false, expirationDate: 5 }, 0)).toBeNull();
});

it("exports and persists FIT website cookies beside Moodle ones", () => {
	const fit: ElectronCookie = {
		name: "fitsess", value: "fixture-only", domain: "www.fit.vut.cz",
		path: "/", secure: true, httpOnly: true, session: true, hostOnly: true,
	};
	const payload = sessionPayload([
		fit,
		{ ...fit, domain: ".fit.vut.cz", name: "fitall" },
		{ ...fit, domain: "fit.vut.cz.attacker.invalid" },
		{ ...fit, domain: ".vut.cz" },
	]);
	expect(payload.cookies.map((c) => c.domain)).toEqual(["www.fit.vut.cz", ".fit.vut.cz"]);
	expect(payload.origin).toBe("https://moodle.vut.cz");
	expect(persistentCookie(fit, 0)?.url).toBe("https://www.fit.vut.cz/");
	expect(allowedLoginUrl("https://www.fit.vut.cz/sp")).toBe(true);
	expect(allowedLoginUrl("https://fit.vut.cz/")).toBe(false);
});

it("keeps login navigation on the allowed HTTPS hosts", () => {
	expect(allowedLoginUrl("https://id.vut.cz/login")).toBe(true);
	expect(allowedLoginUrl("https://moodle.vut.cz/my/")).toBe(true);
	expect(allowedLoginUrl("http://id.vut.cz/login")).toBe(false);
	expect(allowedLoginUrl("https://id.vut.cz.attacker.invalid/")).toBe(false);
	expect(allowedLoginUrl("file:///etc/passwd")).toBe(false);
});
