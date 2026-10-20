// Ports of the in-source #[cfg(test)] tests of src/storage/{projection,adopt,manifest}.rs,
// same names and assertions. Rust `Err(&str)` becomes the thrown message, compared exactly.

import { describe, expect, it } from "vitest";
import { natural, sha256Hex } from "../src/storage/adopt-scan";
import { apply, scalar, strip } from "../src/storage/frontmatter";
import { Progress } from "../src/storage/progress";

function thrown(run: () => unknown): string | undefined {
	try {
		run();
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
	return undefined;
}

const keys = (): [string, string][] => [
	["fpt_id", "a"],
	["fpt_done", "true"],
];
const bytes = (text: string): Buffer => Buffer.from(text, "utf8");

describe("src/storage/projection.rs tests", () => {
	it("should_insert_block_and_strip_it_back_to_body", () => {
		const out = apply("# T\n", keys());
		expect(out).toBe("---\nfpt_id: a\nfpt_done: true\n---\n# T\n");
		expect(apply(out, keys())).toBe(out);
		expect(strip(bytes(out)).equals(bytes("# T\n"))).toBe(true);
	});

	it("should_replace_only_fpt_keys_and_keep_user_lines", () => {
		const text = "---\r\ntags:\r\n  - x\r\nfpt_done: false\r\nfpt_old: 1\r\n# c\r\n---\r\nbody";
		const out = apply(text, keys());
		expect(out).toBe("---\r\ntags:\r\n  - x\r\nfpt_done: true\r\n# c\r\nfpt_id: a\r\n---\r\nbody");
		expect(strip(bytes(out)).equals(bytes("---\r\ntags:\r\n  - x\r\n# c\r\n---\r\nbody"))).toBe(true);
	});

	it("should_reject_malformed_frontmatter", () => {
		expect(thrown(() => apply("---\na: 1\n", keys()))).toBe("unterminated frontmatter");
		expect(thrown(() => apply("---\njust text\n---\n", keys()))).toBe("not a flat mapping");
		expect(strip(bytes("---\na: 1\n")).equals(bytes("---\na: 1\n"))).toBe(true);
	});

	it("should_quote_non_plain_scalars", () => {
		expect(scalar("not done")).toBe("not done");
		expect(scalar("true")).toBe('"true"');
		expect(scalar("a: b")).toBe('"a: b"');
	});
});

describe("src/storage/adopt.rs tests", () => {
	it("sha256_matches_published_vectors", () => {
		expect(sha256Hex(bytes(""))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
		expect(sha256Hex(bytes("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
		expect(sha256Hex(bytes("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))).toBe(
			"248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
		);
	});

	it("natural_order_compares_digit_runs_by_value", () => {
		const names = ["10 b", "2 a", "02 c", "Intro", "intro 2"];
		names.sort((a, b) => natural(a, b));
		expect(names).toEqual(["2 a", "02 c", "10 b", "Intro", "intro 2"]);
	});
});

describe("src/storage/manifest.rs tests", () => {
	it("accumulator_overflow_rejects_positive_weight", () => {
		const i128Max = (BigInt(1) << BigInt(127)) - BigInt(1);
		const stats = new Progress(BigInt(0), BigInt(0), BigInt(0), i128Max);
		expect(thrown(() => stats.add(new Progress(BigInt(0), BigInt(0), BigInt(0), BigInt(1))))).toBe("progress overflow");
	});
});
