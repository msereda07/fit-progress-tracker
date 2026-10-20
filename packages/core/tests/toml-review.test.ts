// Regression cases for toml_edit behaviours the TS document model once got wrong (dotted keys, tables named
// like refreshed fields, replaced `subtasks = []`, header key spelling, artifacts). The expected bytes in
// toml-review-cases.json come from the Rust toml-fuzz binary (tools/toml-fuzz); the live check below
// re-verifies them whenever that binary is built.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeRoot } from "./helpers";
import { type Op, runTs } from "./toml-ops";

interface Case {
	finding: string;
	name: string;
	manifest: string;
	ops: Op[];
	bytes: string;
	lines: string[];
}

const cases = JSON.parse(readFileSync(new URL("./toml-review-cases.json", import.meta.url), "utf8")) as Case[];

describe("toml_edit parity cases", () => {
	it.each(cases.map((c) => [`finding ${c.finding}: ${c.name}`, c] as const))("%s", (_name, c) => {
		const path = join(makeRoot(), "IZP.toml");
		const ts = runTs(path, c.manifest, c.ops);
		expect(ts.lines).toEqual(c.lines);
		expect(ts.bytes).toBe(c.bytes);
	});
});

const BIN = process.env.FPT_TOML_FUZZ_BIN ?? "/tmp/fpt-toml-fuzz-target/debug/toml-fuzz";

describe.skipIf(!existsSync(BIN))("toml_edit parity cases against the Rust binary", () => {
	it("the stored expectations are what Rust produces", () => {
		for (const c of cases) {
			const result = spawnSync(BIN, [], { input: JSON.stringify({ manifest: c.manifest, ops: c.ops }), maxBuffer: 64 * 1024 * 1024 });
			expect(result.status, c.name).toBe(0);
			expect(result.stdout.toString("utf8"), c.name).toBe(c.bytes);
			expect(result.stderr.toString("utf8").split("\n").filter((line) => line !== ""), c.name).toEqual(c.lines);
		}
	});
});
