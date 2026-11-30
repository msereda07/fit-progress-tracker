import { expect, it } from "vitest";
import { errorCode } from "../src/errors";

it("should_classify_cli_errors_for_json_clients", () => {
	const cases: [string, string][] = [
		["/w/IZP.toml changed since read; retry", "conflict"],
		["partial live import retained at /w/IAL.toml; protected_published=1 failures=2", "partial"],
		["missing --semester", "usage"],
		["--events requires --json", "usage"],
		["--session-stdin: cookies: invalid-cookie", "usage"],
		["cookies: missing-moodle-cookies", "auth_expired"],
		["session: expired", "auth_expired"],
		["session: login-or-error-page", "auth_expired"],
		["import: cancelled", "cancelled"],
		["import: cancelled; stage: cleanup", "cancelled"],
		["--rating must be an integer from 1 to 10", "usage"],
		["invalid or repeated option", "usage"],
		["unknown command: x", "usage"],
		["/w/IZP.toml: item a: done must be a Boolean", "failed"],
		["subject not found: IZP", "failed"],
	];
	for (const [message, code] of cases) expect(errorCode(message), message).toBe(code);
});

it("classifies the remaining parser errors and partial web imports like Rust", () => {
	expect(errorCode("option requires a value")).toBe("usage");
	expect(errorCode("unknown option")).toBe("usage");
	expect(errorCode("x: unknown option")).toBe("failed");
	expect(errorCode("partial web import retained at /w/IFJ.toml")).toBe("partial");
	expect(errorCode("adopt: cancelled")).toBe("cancelled");
});
