import * as os from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserSession, courseTarget, LiveError, newLimits, verifyCourseDocument } from "../src/net";
import { fixture, runCleanups } from "./net-helpers";

afterEach(runCleanups);

function codeOf(fn: () => unknown): string {
	try {
		fn();
	} catch (error) {
		return (error as LiveError).code;
	}
	return "";
}

describe("tests/moodle_http.rs", () => {
	it("should_reject_unsafe_targets_and_limits", () => {
		expect(courseTarget("https://moodle.vut.cz/course/view.php?id=302503").courseId).toBe("302503");
		for (const url of [
			"http://moodle.vut.cz/course/view.php?id=1",
			"https://moodle.vut.cz.evil.test/course/view.php?id=1",
			"https://u:p@moodle.vut.cz/course/view.php?id=1",
			"https://moodle.vut.cz/course/view.php?id=1&id=2",
			"https://moodle.vut.cz/course/view.php?id=abc",
			"https://moodle.vut.cz/course/view.php?id=1&token=secret",
		]) {
			expect(codeOf(() => courseTarget(url)), url).toBe("invalid-course-url");
		}
		expect(newLimits(1, 512n).maxFileBytes).toBe(536_870_912n);
		expect(codeOf(() => newLimits(1, 0n))).toBe("invalid-file-limit");
		expect(codeOf(() => newLimits(1, 0xffff_ffff_ffff_ffffn))).toBe("invalid-file-limit");
	});

	it("should_require_selected_course_content_not_login_or_foreign_html", () => {
		const target = courseTarget("https://moodle.vut.cz/course/view.php?id=302503");
		const page = { sourceUrl: target.url.href, html: fixture("ial-course.html") };
		expect(() => verifyCourseDocument(page, target)).not.toThrow();
		for (const html of [
			fixture("login.html"),
			page.html.replaceAll("course-302503", "course-999"),
			"<html><h1>permission denied</h1></html>",
		]) {
			expect(() => verifyCourseDocument({ sourceUrl: target.url.href, html }, target)).toThrow();
		}
	});
});

describe("tests/moodle_browser.rs", () => {
	it("should_refuse_foreign_login_target_before_browser_launch", async () => {
		const error = await BrowserSession.login({ executable: "/does/not/exist", startUrl: new URL("https://example.com/") }).then(
			() => undefined,
			(e: LiveError) => e,
		);
		expect(error?.code).toBe("invalid-start-url");
	});

	it("should_report_missing_browser_without_exposing_protocol_data", async () => {
		const error = await BrowserSession.login({
			executable: "/does/not/exist",
			startUrl: new URL("https://moodle.vut.cz/course/view.php?id=302503"),
		}).then(
			() => undefined,
			(e: LiveError) => e,
		);
		expect(error?.code).toBe("browser-start-failed");
		expect(error?.message).toBe("browser: browser-start-failed");
		expect(os.tmpdir()).toBeTruthy();
	});
});
