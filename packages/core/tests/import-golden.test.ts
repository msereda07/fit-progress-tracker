// Golden gate for the Phase 3 import port: regenerates tests/goldens (except corpus/, the input) from the
// TypeScript port and compares every file byte for byte, one test per LAYOUT.txt category. A golden file
// the port does not produce, or a produced file with no golden, fails with its name.
//
// semantic_probe: probe/* records tests/support/semantic_probe.rs, a test-only model that is not ported.
// Where its golden equals the production golden for the same input, the port must reproduce it byte for
// byte; where semantic_probe itself diverges from production (PROBE_DIVERGENCES, derived from the goldens
// and pinned), the port must reproduce production instead.

import * as fs from "node:fs";
import * as path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { generate, type Out } from "./import-golden-gen";
import { canon, GOLDENS, type Json } from "./import-golden-support";

/** Non-behavioural files: the layout description and the generator's list of unreachable functions. */
const METADATA = new Set(["LAYOUT.txt", "urls/unreachable.json"]);

/** Entries where the semantic_probe golden differs from the production golden (semantic_probe-only behaviour). */
const PROBE_DIVERGENCES = [
	"compare/adjacent.json",
	"probe/corpus.json#moodle_storage-L0078",
	"probe/corpus.json#moodle_storage-L0108",
	"probe/corpus.json#moodle_storage-L0127",
	"probe/corpus.json#moodle_storage-L0127-2",
];

function walk(dir: string, base: string, acc: string[]): void {
	for (const name of fs.readdirSync(dir).sort()) {
		const full = path.join(dir, name);
		const rel = path.relative(base, full).split(path.sep).join("/");
		if (rel === "corpus") continue;
		if (fs.statSync(full).isDirectory()) walk(full, base, acc);
		else acc.push(rel);
	}
}

const read = (rel: string) => JSON.parse(fs.readFileSync(path.join(GOLDENS, rel), "utf8")) as Json;
const obj = (v: Json) => v as { [k: string]: Json };
function stripExtra(v: Json): Json {
	if (Array.isArray(v)) return v.map(stripExtra);
	if (v !== null && typeof v === "object") {
		const o: { [k: string]: Json } = {};
		for (const [k, x] of Object.entries(v)) if (k !== "extra") o[k] = stripExtra(x);
		return o;
	}
	return v;
}

/** The expected probe-category bytes, plus the divergences found, for one golden file. */
function expectedProbe(rel: string, divergences: string[]): string | undefined {
	const same = (a: Json, b: Json) => canon(a) === canon(b);
	if (rel === "probe/corpus.json") {
		const probe = obj(read(rel));
		const prod = obj(read("sidecar/corpus.json"));
		for (const k of Object.keys(probe)) {
			const p = stripExtra(prod[k] as Json);
			if (!same(probe[k] as Json, p)) {
				divergences.push(`${rel}#${k}`);
				probe[k] = p;
			}
		}
		return canon(probe);
	}
	if (rel.startsWith("probe/") && rel !== "probe/functions.json") {
		const probe = read(rel);
		const prod = stripExtra(read(`sidecar/${rel.slice("probe/".length)}`));
		if (same(probe, prod)) return undefined;
		divergences.push(rel);
		return canon(prod);
	}
	if (rel === "saved/ial/semantic-probe.json") {
		const prod = stripExtra(read("saved/ial/semantic-prod.json"));
		if (same(read(rel), prod)) return undefined;
		divergences.push(rel);
		return canon(prod);
	}
	if (rel === "compare/adjacent.json" || rel === "compare/pairs.json") {
		const rows = read(rel) as { [k: string]: Json }[];
		let diverged = false;
		for (const row of rows) {
			if (!same(row.probe as Json, row.prod as Json)) {
				diverged = true;
				row.probe = row.prod as Json;
			}
		}
		if (!diverged) return undefined;
		divergences.push(rel);
		return canon(rows);
	}
	return undefined;
}

let out: Out;
const golden: string[] = [];
const divergences: string[] = [];
const layout = fs.readFileSync(path.join(GOLDENS, "LAYOUT.txt"), "utf8");
const categories = [...new Set([...layout.matchAll(/^([a-z]+)\//gm)].map((m) => m[1] as string))].filter((c) => c !== "corpus");

beforeAll(() => {
	out = generate().out;
	walk(GOLDENS, GOLDENS, golden);
}, 600_000);

describe("rust goldens", () => {
	it("every golden directory is a LAYOUT.txt category", () => {
		const dirs = new Set(golden.filter((g) => g.includes("/")).map((g) => g.split("/")[0] as string));
		expect([...dirs].filter((d) => !categories.includes(d))).toEqual([]);
		expect(categories.filter((c) => !dirs.has(c))).toEqual([]);
		for (const m of METADATA) expect(golden).toContain(m);
	});

	for (const category of categories) {
		it(`category ${category} matches byte for byte`, () => {
			const files = golden.filter((g) => g.startsWith(`${category}/`) && !METADATA.has(g));
			expect(files.length).toBeGreaterThan(0);
			const failures: string[] = [];
			for (const rel of files) {
				const actual = out.get(rel);
				if (actual === undefined) {
					failures.push(`MISSING ${rel}`);
					continue;
				}
				const expected = expectedProbe(rel, divergences) ?? fs.readFileSync(path.join(GOLDENS, rel), "utf8");
				const got = new TextDecoder().decode(actual);
				if (got !== expected || Buffer.compare(Buffer.from(expected), Buffer.from(actual)) !== 0) failures.push(`DIFFERS ${rel}${firstLine(expected, got)}`);
			}
			for (const rel of out.keys()) if (rel.startsWith(`${category}/`) && !golden.includes(rel)) failures.push(`STALE ${rel}`);
			console.log(`${category}: ${files.length - failures.filter((f) => !f.startsWith("STALE")).length}/${files.length} matched`);
			expect(failures).toEqual([]);
		});
	}

	it("semantic_probe divergences from production are exactly the pinned ones", () => {
		const found: string[] = [];
		for (const rel of golden) expectedProbe(rel, found);
		expect(found.sort()).toEqual(PROBE_DIVERGENCES);
	});
});

function firstLine(expected: string, actual: string): string {
	const e = expected.split("\n");
	const a = actual.split("\n");
	let i = 0;
	while (i < e.length && e[i] === a[i]) i++;
	return ` (line ${i + 1}: expected ${JSON.stringify((e[i] ?? "").slice(0, 300))} got ${JSON.stringify((a[i] ?? "").slice(0, 300))})`;
}
