import { describe, expect, it } from "vitest";
import {
	allowed,
	expandSwitch,
	expandSwitches,
	flags,
	isHelp,
	jsonCommandError,
	liveLimits,
	parseGlobals,
	rustTrim,
	selectionAscii,
	shellWords,
} from "../src/args";

describe("global flags", () => {
	it("accepts each global flag once, before the command", () => {
		const { globals, error } = parseGlobals(["--json", "--root", "/w", "--events", "list-items", "--json"]);
		expect(error).toBeUndefined();
		expect(globals).toMatchObject({ root: "/w", json: true, events: true, sessionStdin: false });
		expect(globals.args).toEqual(["list-items", "--json"]);
	});

	it("leaves a repeated global flag as the command", () => {
		const { globals } = parseGlobals(["--json", "--json", "list-items"]);
		expect(globals.args).toEqual(["--json", "list-items"]);
	});

	it("reports the Rust validation messages", () => {
		expect(parseGlobals(["--root"]).error).toBe("--root requires a path");
		expect(parseGlobals(["--events", "list-items"]).error).toBe("--events requires --json");
		expect(parseGlobals(["--session-stdin", "list-items"]).error).toBe("--session-stdin requires --json");
		expect(parseGlobals(["--json", "--session-stdin", "rate"]).error).toBe(
			"--session-stdin supports only session-check, moodle-courses, check-moodle, import-moodle --url, import-links, crawl, import-node, scan-node, nextcloud-check, nextcloud-list and nextcloud-sync",
		);
		expect(parseGlobals(["--json", "--session-stdin", "import-links"]).error).toBeUndefined();
		expect(parseGlobals(["--json", "--session-stdin", "crawl"]).error).toBeUndefined();
		expect(parseGlobals(["--json", "--session-stdin", "import-node"]).error).toBeUndefined();
		expect(parseGlobals(["--json", "--session-stdin", "scan-node"]).error).toBeUndefined();
	});

	it("rejects interactive commands in JSON mode", () => {
		const message = "--json requires a one-shot command; the shell, help and --live select are interactive";
		expect(jsonCommandError([])).toBe(message);
		expect(jsonCommandError(["help"])).toBe(message);
		expect(jsonCommandError(["rate", "--help"])).toBe(message);
		expect(jsonCommandError(["import-moodle", "--live", "select"])).toBe(message);
		expect(jsonCommandError(["import-moodle", "--html", "x"])).toBeUndefined();
		expect(isHelp([])).toBe(true);
		expect(isHelp(["list-items", "--help"])).toBe(true);
		expect(isHelp(["list-items"])).toBe(false);
	});
});

describe("options", () => {
	it("parses strict pairs and allows values that start with --", () => {
		expect([...flags(["--title", "--foo", "--kind", "note"])]).toEqual([
			["--title", "--foo"],
			["--kind", "note"],
		]);
	});

	it("rejects repeats, non-option keys and odd counts with the Rust texts", () => {
		expect(() => flags(["--a", "1", "--a", "2"])).toThrow(/^invalid or repeated option$/);
		expect(() => flags(["a", "1"])).toThrow(/^invalid or repeated option$/);
		expect(() => flags(["--a"])).toThrow(/^option requires a value$/);
		expect(() => flags(["--x=y"])).toThrow(/^option requires a value$/);
		expect(() => allowed(flags(["--x", "1"]), ["--y"])).toThrow(/^unknown option$/);
	});

	it("expands the bare --apply switch only", () => {
		expect(expandSwitches(["adopt", "--apply", "--folder", "f"])).toEqual(["adopt", "--apply", "true", "--folder", "f"]);
		expect(expandSwitches(["adopt", "--folder", "f", "--apply"])).toEqual(["adopt", "--folder", "f", "--apply", "true"]);
		expect(expandSwitches(["adopt", "--apply", "yes"])).toEqual(["adopt", "--apply", "yes"]);
	});
});

describe("shell words", () => {
	it("splits on whitespace and keeps quoted text and escaped quotes", () => {
		expect(shellWords('add --title "Week 1 \\"intro\\""  --kind note')).toEqual(["add", "--title", 'Week 1 "intro"', "--kind", "note"]);
		expect(shellWords('rate --item ""')).toEqual(["rate", "--item", ""]);
		expect(shellWords("a\u00a0b\u3000c")).toEqual(["a", "b", "c"]);
	});

	it("rejects an unterminated quote", () => {
		expect(() => shellWords('add --title "open')).toThrow(/^unterminated double quote$/);
	});
});

describe("live limits", () => {
	it("defaults to depth 1 and 512 MiB", () => {
		expect(liveLimits(new Map())).toEqual({ depth: 1, maxFileBytes: 512n * 1024n * 1024n });
	});

	it("accepts digits only and reports the Rust messages", () => {
		expect(() => liveLimits(new Map([["--depth", "-1"]]))).toThrow(/^--depth must be a nonnegative integer$/);
		expect(() => liveLimits(new Map([["--depth", "+1"]]))).toThrow(/^--depth must be a nonnegative integer$/);
		expect(() => liveLimits(new Map([["--depth", ""]]))).toThrow(/^--depth must be a nonnegative integer$/);
		expect(() => liveLimits(new Map([["--depth", "4294967296"]]))).toThrow(/^--depth is too large$/);
		expect(() => liveLimits(new Map([["--max-file-mib", "18446744073709551616"]]))).toThrow(/^--max-file-mib is too large$/);
		expect(() => liveLimits(new Map([["--max-file-mib", "0"]]))).toThrow(/^options: invalid-file-limit$/);
		expect(() => liveLimits(new Map([["--max-file-mib", "18446744073709551615"]]))).toThrow(/^options: invalid-file-limit$/);
		expect(liveLimits(new Map([["--depth", "007"]])).depth).toBe(7);
	});

	it("reads the fetch whitelist as cleaned, de-duplicated lists; empty allows nothing", () => {
		const limits = liveLimits(
			new Map([
				["--allow-hosts", " Moodle.VUT.cz, https://www.fit.vut.cz/study/ ,,moodle.vut.cz"],
				["--allow-activities", "page,mod_url,PAGE"],
			]),
		);
		expect(limits.hosts).toEqual(["moodle.vut.cz", "www.fit.vut.cz"]);
		expect(limits.activities).toEqual(["page", "url"]);
		expect(liveLimits(new Map([["--allow-hosts", ""]])).hosts).toEqual([]);
		expect(() => liveLimits(new Map([["--allow-hosts", "a b"]]))).toThrow(/^--allow-hosts: invalid host a b$/);
		expect(() => liveLimits(new Map([["--allow-activities", "forum"]]))).toThrow(/^--allow-activities: invalid activity type forum$/);

		const crawlLimits = liveLimits(
			new Map([
				["--allow-urls", " Moodle.VUT.cz, https://www.fit.vut.cz/study/course/ ,,moodle.vut.cz"],
				["--allow-types", "doc, WEB, pdf, video"],
			]),
		);
		expect(crawlLimits.allowUrls).toEqual(["moodle.vut.cz", "www.fit.vut.cz/study/course"]);
		expect(crawlLimits.allowTypes).toEqual(["doc", "web", "video"]);
		expect(liveLimits(new Map([["--allow-urls", ""]])).allowUrls).toEqual([]);
		expect(liveLimits(new Map([["--allow-types", ""]])).allowTypes).toEqual([]);
		expect(() => liveLimits(new Map([["--allow-urls", "not a url"]]))).toThrow(/^--allow-urls: invalid URL rule not a url$/);
		expect(() => liveLimits(new Map([["--allow-types", "audio"]]))).toThrow(/^--allow-types: invalid content type audio$/);

		expect(liveLimits(new Map([["--clean-names", "true"]])).cleanNames).toBe(true);
		expect(liveLimits(new Map([["--clean-names", "false"]])).cleanNames).toBe(false);
		expect(() => liveLimits(new Map([["--clean-names", "maybe"]]))).toThrow(/^--clean-names must be true or false$/);
		expect(expandSwitch(["crawl", "--clean-names", "--depth", "1"], "--clean-names")).toEqual([
			"crawl", "--clean-names", "true", "--depth", "1",
		]);
	});
});

describe("selection destination title", () => {
	it("drops a trailing parenthesis and transliterates Czech letters", () => {
		expect(selectionAscii("Algoritmy (IAL)")).toBe("Algoritmy");
		expect(selectionAscii("Řízení a Ůčty")).toBe("Rizeni-a-Ucty");
		expect(selectionAscii("C++ & Java")).toBe("C-----Java");
		expect(selectionAscii("x".repeat(130))).toHaveLength(120);
	});

	it("trims Rust Unicode whitespace", () => {
		expect(rustTrim("\u0085 a \u3000")).toBe("a");
		expect(rustTrim("\ufeffa")).toBe("\ufeffa");
	});
});
