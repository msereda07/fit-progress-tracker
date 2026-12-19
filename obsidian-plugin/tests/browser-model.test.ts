import { describe, expect, it } from "vitest";
import { cookieSetDetails, fallbackTabTitle, parseOpenableUrl, selectBrowserCookies } from "../src/browser-model";
import type { ElectronCookie } from "../src/session-model";

const NOW = 1_700_000_000;

function makeCookie(overrides: Partial<ElectronCookie> = {}): ElectronCookie {
	return {
		name: "MoodleSession",
		value: "auth-token",
		domain: "moodle.vut.cz",
		hostOnly: true,
		path: "/",
		secure: true,
		httpOnly: true,
		session: false,
		expirationDate: NOW + 3600,
		sameSite: "lax",
		...overrides,
	};
}

describe("parseOpenableUrl & fallbackTabTitle", () => {
	it("accepts http and https URLs and rejects unsafe schemes", () => {
		expect(parseOpenableUrl("  https://moodle.vut.cz/course/view.php?id=42  ")).toBe(
			"https://moodle.vut.cz/course/view.php?id=42",
		);
		expect(parseOpenableUrl("http://example.test/page")).toBe("http://example.test/page");
		expect(parseOpenableUrl("javascript:alert(1)")).toBeNull();
		expect(parseOpenableUrl("file:///etc/passwd")).toBeNull();
		expect(parseOpenableUrl("data:text/html,hi")).toBeNull();
		expect(parseOpenableUrl("not a url")).toBeNull();
		expect(parseOpenableUrl("")).toBeNull();
	});

	it("derives a concise hostname fallback title", () => {
		expect(fallbackTabTitle("https://moodle.vut.cz/my/")).toBe("moodle.vut.cz");
		expect(fallbackTabTitle("invalid")).toBe("Web browser");
	});
});

describe("cookieSetDetails", () => {
	it("preserves host-only vs domain scope and session vs persistent lifetime", () => {
		expect(cookieSetDetails(makeCookie(), NOW)).toEqual({
			url: "https://moodle.vut.cz/",
			name: "MoodleSession",
			value: "auth-token",
			path: "/",
			secure: true,
			httpOnly: true,
			expirationDate: NOW + 3600,
			sameSite: "lax",
		});

		const fitDomain = makeCookie({
			name: "fitsess",
			domain: ".fit.vut.cz",
			hostOnly: false,
			session: true,
			expirationDate: undefined,
			sameSite: "strict",
		});
		expect(cookieSetDetails(fitDomain, NOW)).toEqual({
			url: "https://fit.vut.cz/",
			name: "fitsess",
			value: "auth-token",
			domain: ".fit.vut.cz",
			path: "/",
			secure: true,
			httpOnly: true,
			sameSite: "strict",
		});
	});

	it("drops expired cookies and enforces __Host- / __Secure- / SameSite=None rules", () => {
		expect(cookieSetDetails(makeCookie({ expirationDate: NOW - 1 }), NOW)).toBeNull();
		expect(cookieSetDetails(makeCookie({ name: "__Secure-SID", secure: false }), NOW)).toBeNull();
		expect(cookieSetDetails(makeCookie({ name: "__Host-SID", secure: false }), NOW)).toBeNull();

		// __Host- must be host-only on path "/" even if input metadata claims otherwise.
		const hostCookie = cookieSetDetails(
			makeCookie({ name: "__Host-GAPS", domain: ".moodle.vut.cz", hostOnly: false, path: "/sub", sameSite: "unspecified" }),
			NOW,
		);
		expect(hostCookie).toEqual({
			url: "https://moodle.vut.cz/",
			name: "__Host-GAPS",
			value: "auth-token",
			path: "/",
			secure: true,
			httpOnly: true,
			expirationDate: NOW + 3600,
		});

		// SameSite=None (no_restriction) is omitted when secure is false.
		const insecureNone = cookieSetDetails(makeCookie({ secure: false, sameSite: "no_restriction" }), NOW);
		expect(insecureNone?.sameSite).toBeUndefined();
		expect(insecureNone?.url).toBe("http://moodle.vut.cz/");

		const secureNone = cookieSetDetails(makeCookie({ secure: true, sameSite: "no_restriction" }), NOW);
		expect(secureNone?.sameSite).toBe("no_restriction");
	});
});

describe("selectBrowserCookies", () => {
	it("overwrites guest/stale Moodle and FIT cookies, skips identical ones, and never exports id.vut.cz", () => {
		const moodleFresh = makeCookie({ name: "MoodleSession", value: "fresh-session" });
		const fitSame = makeCookie({ name: "fitsess", domain: "www.fit.vut.cz", value: "same-val" });
		const ssoLeak = makeCookie({ name: "SSO", domain: "id.vut.cz", value: "must-not-sync" });

		const plan = selectBrowserCookies({
			moodleCookies: [moodleFresh, fitSame, ssoLeak],
			siteCookies: [],
			existingTargetCookies: [
				makeCookie({ name: "MoodleSession", value: "guest-session" }),
				makeCookie({ name: "fitsess", domain: "www.fit.vut.cz", value: "same-val" }),
			],
			nowSeconds: NOW,
		});

		expect(plan).toHaveLength(1);
		expect(plan[0]).toEqual({
			isVut: true,
			details: {
				url: "https://moodle.vut.cz/",
				name: "MoodleSession",
				value: "fresh-session",
				path: "/",
				secure: true,
				httpOnly: true,
				expirationDate: NOW + 3600,
				sameSite: "lax",
			},
		});
	});

	it("adds missing or expired third-party site cookies without overwriting active Web Viewer logins or leaking VUT hosts", () => {
		const googleExisting = makeCookie({ name: "SID", domain: ".google.com", hostOnly: false, value: "fpt-google" });
		const googleMissing = makeCookie({ name: "HSID", domain: ".google.com", hostOnly: false, value: "fpt-hsid" });
		const msExpired = makeCookie({ name: "ESTSAUTH", domain: ".microsoftonline.com", hostOnly: false, value: "fpt-ms" });
		const vutInSites = makeCookie({ name: "MoodleSession", domain: "moodle.vut.cz", value: "wrong-source" });

		const plan = selectBrowserCookies({
			moodleCookies: [],
			siteCookies: [googleExisting, googleMissing, msExpired, vutInSites],
			existingTargetCookies: [
				makeCookie({ name: "SID", domain: ".google.com", hostOnly: false, value: "user-personal-google" }),
				makeCookie({
					name: "ESTSAUTH",
					domain: ".microsoftonline.com",
					hostOnly: false,
					value: "old-expired",
					expirationDate: NOW - 10,
				}),
			],
			nowSeconds: NOW,
		});

		expect(plan.map((item) => [item.isVut, item.details.name, item.details.value])).toEqual([
			[false, "HSID", "fpt-hsid"],
			[false, "ESTSAUTH", "fpt-ms"],
		]);
	});
});
