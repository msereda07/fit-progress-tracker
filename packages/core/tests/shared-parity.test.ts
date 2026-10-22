// Parity of src/shared/{url,text}.ts with the Rust reference: rust-url 2.5 as used by import/moodle.rs
// `clean_url`/`url_key`, and Rust 1.96 `str::lines`. Expected values were produced by running the Rust code.

import { describe, expect, it } from "vitest";
import { lines } from "../src/shared/text";
import { cleanUrl, hrefOf, parseUrl, pathOf, urlKey } from "../src/shared/url";

const BASE = "https://moodle.vut.cz/course/view.php?id=1";

describe("`^` handling follows rust-url only for carets present in the input", () => {
	const cases: [string, string, string][] = [
		["private-use U+E000 stays encoded", "https://moodle.vut.cz/a\uE000b", "https://moodle.vut.cz/a%EE%80%80b"],
		["encoded U+E000 stays encoded", "https://moodle.vut.cz/a%EE%80%80b", "https://moodle.vut.cz/a%EE%80%80b"],
		["caret stays a caret", "https://moodle.vut.cz/a^b", "https://moodle.vut.cz/a^b"],
		["caret next to U+E000", "https://moodle.vut.cz/a^b\uE000c", "https://moodle.vut.cz/a^b%EE%80%80c"],
		["caret next to %EE%80%80", "https://moodle.vut.cz/a^b%EE%80%80c", "https://moodle.vut.cz/a^b%EE%80%80c"],
		["caret next to lowercase %ee%80%80", "https://moodle.vut.cz/a^b%ee%80%80c", "https://moodle.vut.cz/a^b%ee%80%80c"],
		["caret next to U+E001", "https://moodle.vut.cz/a\uE001^b", "https://moodle.vut.cz/a%EE%80%81^b"],
		["query and fragment carets", "https://moodle.vut.cz/a?x=^#^", "https://moodle.vut.cz/a?x=^#^"],
		["relative path caret", "/a^b", "https://moodle.vut.cz/a^b"],
		["scheme-relative caret", "//h/p^q", "https://h/p^q"],
	];
	for (const [name, href, want] of cases) it(name, () => expect(cleanUrl(BASE, href)).toBe(want));

	it("a base holding U+E000 or %EE%80%80 does not disturb carets in the href", () => {
		for (const base of ["https://moodle.vut.cz/a\uE000b", "https://moodle.vut.cz/a%EE%80%80b"]) {
			expect(cleanUrl(base, "p^q")).toBe("https://moodle.vut.cz/p^q");
			expect(cleanUrl(base, "../z")).toBe("https://moodle.vut.cz/z");
		}
	});

	it("pathOf and urlKey of an unmarked URL keep U+E000 encoded", () => {
		const url = parseUrl("https://moodle.vut.cz/a\uE000b");
		expect(url && pathOf(url)).toBe("/a%EE%80%80b");
		expect(url && hrefOf(url)).toBe("https://moodle.vut.cz/a%EE%80%80b");
		expect(urlKey("https://moodle.vut.cz/a\uE000b?x=1#f")).toBe("https://moodle.vut.cz/a%EE%80%80b?x=1");
		expect(urlKey("https://moodle.vut.cz/a^b\uE000c")).toBe("https://moodle.vut.cz/a^b%EE%80%80c");
	});
});

describe("scheme-relative hrefs: only a literal `//` followed by `/` or `\\` is an empty host", () => {
	const combos = (n: number): string[] => (n === 0 ? [""] : combos(n - 1).flatMap((c) => [`${c}/`, `${c}\\`]));
	// All 60 slash/backslash prefixes of length 2..5, checked against rust-url: `//` + `/`|`\` is rejected,
	// everything else resolves to the host `x`.
	for (let n = 2; n <= 5; n++) {
		it(`${n}-character prefixes`, () => {
			for (const prefix of combos(n)) {
				const rejected = prefix.startsWith("//") && prefix.length > 2;
				expect(cleanUrl(BASE, `${prefix}x`), JSON.stringify(prefix)).toBe(rejected ? undefined : "https://x/");
			}
		});
	}
	it("keeps path, query and fragment, on an http base", () => {
		expect(cleanUrl("http://moodle.vut.cz/a/b", "/\\/x/p?q#f")).toBe("http://x/p?q#f");
		expect(cleanUrl("http://moodle.vut.cz/a/b", "\\//x/p?q#f")).toBe("http://x/p?q#f");
		expect(cleanUrl("http://moodle.vut.cz/a/b", "//\\x/p?q#f")).toBeUndefined();
		expect(cleanUrl("http://moodle.vut.cz/a/b", "///x/p?q#f")).toBeUndefined();
	});
	it("a leading space is trimmed before the check, other controls reject the href", () => {
		expect(cleanUrl(BASE, " ///x")).toBeUndefined();
		expect(cleanUrl(BASE, " /\\/x")).toBe("https://x/");
		expect(cleanUrl(BASE, "\t/\\/x")).toBeUndefined();
	});
});

describe("str::lines", () => {
	it("keeps the carriage return of an unterminated last line", () => {
		expect(lines("x\r")).toEqual(["x\r"]);
		expect(lines("\r")).toEqual(["\r"]);
		expect(lines("x\r\ny\r")).toEqual(["x", "y\r"]);
	});
	it("drops one carriage return before each newline", () => {
		expect(lines("x\r\n")).toEqual(["x"]);
		expect(lines("x\r\r\ny\n\nz")).toEqual(["x\r", "y", "", "z"]);
		expect(lines("")).toEqual([]);
		expect(lines("\n")).toEqual([""]);
	});
});
