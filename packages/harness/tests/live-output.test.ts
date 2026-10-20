import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { envelope, FixtureDir, REPO, runCli, type CliOutput } from "../src/index";

const NOTICE = "Complete VUT SSO/MFA in the dedicated Chrome window. Close the window to cancel.";

/** Installs the fake browser, which exits at once so login fails after the notice. */
function liveUrlImport(json: boolean): CliOutput {
	const dir = new FixtureDir();
	const browser = dir.join("fake-browser.mjs");
	fs.copyFileSync(path.join(REPO, "packages/harness/fixtures/fake-browser.mjs"), browser);
	fs.chmodSync(browser, 0o755);
	// The fake itself must work, otherwise the CLI failure below would prove nothing.
	const probe = spawnSync(browser, [], { env: { ...process.env, FPT_FAKE_EXIT: "1" } });
	expect(probe.error, "fake browser must be executable").toBeUndefined();
	expect(probe.status, `fake browser stderr: ${probe.stderr?.toString()}`).toBe(0);
	return runCli(
		[
			"--root",
			dir.path,
			...(json ? ["--json"] : []),
			"import-moodle",
			"--url",
			"https://moodle.vut.cz/course/view.php?id=302503",
			"--destination",
			dir.join("subject"),
			"--browser",
			browser,
		],
		{ env: { ...process.env, FPT_FAKE_EXIT: "1" } },
	);
}

describe("live_output", () => {
	it("should_keep_json_url_import_to_one_envelope_line_and_empty_stderr", () => {
		const output = liveUrlImport(true);
		expect(output.status).not.toBe(0);
		expect(output.stderr).toBe("");
		const value = envelope(output);
		expect(value.ok).toBe(false);
		expect(value.warnings).toEqual([{ source_id: "", code: "login-notice", message: NOTICE }]);
	});

	it("should_print_login_notice_to_stdout_and_error_to_stderr_in_text_mode", () => {
		const output = liveUrlImport(false);
		expect(output.status).not.toBe(0);
		expect(output.stdout).toBe(`${NOTICE}\n`);
		expect(output.stderr).toContain("browser-closed");
	});
});
