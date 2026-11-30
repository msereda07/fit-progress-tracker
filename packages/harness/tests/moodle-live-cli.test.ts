import { describe, expect, it } from "vitest";
import { FixtureDir, runCli, type CliOutput } from "../src/index";

const COURSE = "https://moodle.vut.cz/course/view.php?id=302503";

/** Runs without `--root` (as the Rust tests did), but in a fresh directory so nothing lands in the repo. */
function run(args: readonly string[]): CliOutput {
	return runCli(args, { cwd: new FixtureDir().path });
}

describe("moodle_live_cli", () => {
	it("should_reject_mixed_saved_live_flags_before_browser", () => {
		const r = run([
			"import-moodle",
			"--html",
			"missing.html",
			"--url",
			COURSE,
			"--destination",
			"unused",
			"--browser",
			"/does/not/exist",
		]);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("mutually exclusive");
	});

	it("should_validate_live_options_before_browser_start", () => {
		for (const [flag, value] of [
			["--depth", "-1"],
			["--depth", "abc"],
			["--max-file-mib", "0"],
			["--max-file-mib", "18446744073709551615"],
		]) {
			const r = run([
				"import-moodle",
				"--url",
				COURSE,
				"--destination",
				"unused",
				"--browser",
				"/does/not/exist",
				flag,
				value,
			]);
			expect(r.status, `${flag} ${value}`).not.toBe(0);
			expect(r.stderr, `${flag} ${value}`).not.toContain("browser-start-failed");
		}
		const r = run([
			"import-moodle",
			"--url",
			"https://external.example/course/view.php?id=1",
			"--destination",
			"unused",
			"--browser",
			"/does/not/exist",
		]);
		expect(r.stderr).toContain("invalid-course-url");
	});

	it("should_keep_saved_live_only_options_rejected_and_live_browser_failure_clear", () => {
		let r = run(["import-moodle", "--html", "missing.html", "--destination", "unused", "--depth", "1"]);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("unknown option");
		r = run(["import-moodle", "--url", COURSE, "--destination", "unused", "--browser", "/does/not/exist"]);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("browser-start-failed");
	});

	it("should_reject_selection_conflicts_and_missing_semester_before_browser", () => {
		let r = run([
			"import-moodle",
			"--live",
			"select",
			"--url",
			COURSE,
			"--semester",
			"2026-2027/winter",
			"--browser",
			"/does/not/exist",
		]);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("unknown option");
		r = run(["import-moodle", "--live", "wrong", "--browser", "/does/not/exist"]);
		expect(r.stderr).toContain("--live must be select");
	});
});
