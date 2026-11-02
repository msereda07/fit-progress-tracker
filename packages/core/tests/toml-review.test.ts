// Regression cases for toml_edit behaviours the TS document model once got wrong (dotted keys, tables named
// like refreshed fields, replaced `subtasks = []`, header key spelling, artifacts). The expected bytes in
// toml-review-cases.json were recorded from the former Rust implementation (toml_edit).

import { readFileSync } from "node:fs";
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
