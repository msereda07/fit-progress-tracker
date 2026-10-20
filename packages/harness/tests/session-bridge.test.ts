// Cross-process contract of `--session-stdin`: the plugin pipes Moodle cookies as the
// first stdin line. Every case here fails before any network request.
import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { envelope, finished, FixtureDir, spawnCli, withDeadline, type CliOutput } from "../src/index";

const SECRET = "never-print-this-cookie-value";
const COURSE = "https://moodle.vut.cz/course/view.php?id=302503";

/** Writes `input`, closes stdin, and returns the output. */
async function run(args: readonly string[], input: string): Promise<CliOutput> {
	const root = new FixtureDir();
	const child = spawnCli(["--root", root.path, ...args]);
	// The binary may exit before reading (usage errors), so a broken pipe is fine.
	child.stdin.on("error", () => {});
	const done = finished(child);
	child.stdin.end(input);
	return withDeadline(done, 60_000, "CLI exit");
}

function secretFreeEnvelope(output: CliOutput): any {
	expect(output.stdout).not.toContain(SECRET);
	return envelope(output);
}

function payload(cookies: unknown[]): string {
	return `${JSON.stringify({ v: 1, origin: "https://moodle.vut.cz", cookies })}\n`;
}

function cookie(domain: string): object {
	return { name: "C", value: SECRET, domain, path: "/", secure: true, httpOnly: true, session: true, expires: -1 };
}

describe("session_bridge", () => {
	it("should_accept_session_stdin_only_with_json_and_session_commands", async () => {
		const first = await run(["--session-stdin", "moodle-courses"], "");
		expect(first.status).not.toBe(0);
		expect(first.stdout).toBe("");
		expect(first.stderr).toContain("--session-stdin requires --json");
		for (const args of [
			["--json", "--session-stdin", "list-semesters"],
			["--json", "--session-stdin", "import-moodle", "--html", "x.html", "--destination", "d"],
			["--json", "--session-stdin", "import-moodle", "--url", COURSE, "--destination", "d", "--browser", "/does/not/exist"],
			["--json", "moodle-courses"],
			["--json", "session-check"],
			["--json", "check-moodle", "--url", COURSE],
			["--json", "--session-stdin", "session-check", "--cookies", SECRET],
		]) {
			const output = await run(args, payload([cookie("moodle.vut.cz")]));
			expect(output.status, JSON.stringify(args)).not.toBe(0);
			const value = secretFreeEnvelope(output);
			expect(value.ok).toBe(false);
			expect(value.error.code, `${JSON.stringify(args)}: ${JSON.stringify(value)}`).toBe("usage");
		}
	});

	it("should_classify_payload_errors_without_echoing_cookie_values", async () => {
		const cases: [string, string][] = [
			["", "usage"],
			[`${SECRET}\n`, "usage"],
			[`${JSON.stringify({ v: 1, origin: "https://id.vut.cz", cookies: [cookie("moodle.vut.cz")] })}\n`, "usage"],
			[`${JSON.stringify({ v: 1, origin: "https://moodle.vut.cz", cookies: [], password: SECRET })}\n`, "usage"],
			[`${"x".repeat(300 * 1024)}\n`, "usage"],
			[payload([cookie("id.vut.cz"), cookie(".google.com")]), "auth_expired"],
			[payload([]), "auth_expired"],
		];
		for (const command of [["session-check"], ["moodle-courses"], ["check-moodle", "--url", COURSE]]) {
			for (const [input, code] of cases) {
				const output = await run(["--json", "--session-stdin", ...command], input);
				expect(output.status).not.toBe(0);
				const value = secretFreeEnvelope(output);
				expect(value.command).toBe(command[0]);
				expect(value.error.code, `${JSON.stringify(command)}: ${JSON.stringify(value)}`).toBe(code);
			}
		}
	});

	it("should_read_only_the_payload_line_while_events_stdin_stays_open", async () => {
		const root = new FixtureDir();
		const destination = root.join("subject");
		const child = spawnCli([
			"--root",
			root.path,
			"--json",
			"--events",
			"--session-stdin",
			"import-moodle",
			"--url",
			COURSE,
			"--destination",
			destination,
		]);
		const done = finished(child);
		child.stdin.write(payload([cookie("id.vut.cz")]));
		// Stdin stays open: the run must end on its own instead of waiting for EOF.
		const output = await withDeadline(done, 60_000, "CLI waited for stdin EOF after the payload line");
		child.stdin.destroy();
		const value = secretFreeEnvelope(output);
		expect(value.command).toBe("import-moodle");
		expect(value.error.code).toBe("auth_expired");
		expect(fs.existsSync(destination)).toBe(false);
	});
});
