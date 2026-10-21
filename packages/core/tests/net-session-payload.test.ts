import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { MAX_PAYLOAD_BYTES, parsePayloadLine, readPayload } from "../src/net";

const SECRET = "s3cr3t-cookie-value";
const ORIGIN = "https://moodle.vut.cz";

function cookie(domain: string, name: string): Record<string, unknown> {
	return {
		name,
		value: SECRET,
		domain,
		path: "/",
		secure: true,
		httpOnly: true,
		session: true,
		expires: -1,
		sameSite: "Lax",
	};
}

const line = (cookies: unknown): string => `${JSON.stringify({ v: 1, origin: ORIGIN, cookies })}\n`;
const parse = (text: string) => parsePayloadLine(Buffer.from(text));

function errorOf(fn: () => unknown): string {
	try {
		fn();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("expected an error");
}

describe("src/import/session.rs read_payload tests", () => {
	it("should_read_only_the_first_line_and_leave_cancel_lines_unread", async () => {
		const input = new PassThrough();
		input.end(Buffer.from(`${line([cookie("moodle.vut.cz", "MoodleSession")])}cancel\n`));
		const payload = await readPayload(input);
		expect(input.read()?.toString()).toBe("cancel\n");
		const root = new URL("https://moodle.vut.cz/");
		const jar = payload.jar([root]);
		expect(jar.getCookieStringSync("https://moodle.vut.cz/my/")).toBe(`MoodleSession=${SECRET}`);
		expect(jar.getCookieStringSync("https://id.vut.cz/")).toBe("");
	});

	it("should_drop_foreign_hosts_and_report_missing_moodle_cookies", () => {
		const cookies = [cookie("id.vut.cz", "SSO"), cookie(".google.com", "NID"), cookie("evil.moodle.vut.cz.example", "X")];
		const root = new URL("https://moodle.vut.cz/");
		expect(errorOf(() => parse(line(cookies)).jar([root]))).toBe("cookies: missing-moodle-cookies");
		const mixed = [cookie(".moodle.vut.cz", "MoodleSession"), cookie("id.vut.cz", "SSO")];
		const jar = parse(line(mixed)).jar([root]);
		expect(jar.getCookieStringSync(root.href)).not.toContain("SSO");
		expect(jar.getCookieStringSync(root.href)).toContain("MoodleSession");
	});

	it("should_keep_fit_website_cookies_apart_from_moodle_ones", () => {
		const cookies = [
			cookie("moodle.vut.cz", "MoodleSession"),
			cookie("www.fit.vut.cz", "fitsess"),
			cookie(".fit.vut.cz", "fitall"),
			cookie("id.vut.cz", "SSO"),
		];
		const payload = parse(line(cookies));
		const file = "https://www.fit.vut.cz/study/course/IFJ/private/l1.pdf";
		const moodle = new URL("https://moodle.vut.cz/");
		const fit = payload.fitJar();
		const header = fit.getCookieStringSync(file);
		expect(header).toContain("fitsess=");
		expect(header).toContain("fitall=");
		expect(header).not.toContain("MoodleSession");
		expect(header).not.toContain("SSO");
		expect(fit.getCookieStringSync(moodle.href)).toBe("");
		expect(payload.jar([moodle]).getCookieStringSync(moodle.href)).not.toContain("fit");
		const onlyMoodle = parse(line([cookie("moodle.vut.cz", "MoodleSession")]));
		expect(onlyMoodle.fitJar().getCookieStringSync(file)).toBe("");
	});

	it("should_reject_malformed_payloads_without_echoing_values", () => {
		const good = [cookie("moodle.vut.cz", "MoodleSession")];
		const badCookie = cookie("moodle.vut.cz", "MoodleSession");
		delete badCookie.session;
		for (const input of [
			"",
			`${SECRET}\n`,
			`${JSON.stringify({ v: 2, origin: ORIGIN, cookies: good })}\n`,
			`${JSON.stringify({ v: 1, origin: "https://evil.example", cookies: good })}\n`,
			`${JSON.stringify({ v: 1, origin: ORIGIN, cookies: good, password: SECRET })}\n`,
			`${JSON.stringify({ v: 1, origin: ORIGIN, cookies: { a: SECRET } })}\n`,
			`${"x".repeat(MAX_PAYLOAD_BYTES + 1)}\n`,
		]) {
			const error = errorOf(() => parse(input));
			expect(error.startsWith("--session-stdin: "), error).toBe(true);
			expect(error).not.toContain(SECRET);
		}
		const error = errorOf(() => parse(line([badCookie])).jar([new URL("https://moodle.vut.cz/")]));
		expect(error).toBe("--session-stdin: cookies: invalid-cookie");
	});
});
