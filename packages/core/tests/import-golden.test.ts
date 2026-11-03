// Golden gate for the Phase 3 import port: regenerates tests/goldens (except corpus/, the input) from the
// TypeScript port and compares every file byte for byte, one test per LAYOUT.txt category. A golden file
// the port does not produce, or a produced file with no golden, fails with its name.
//
// semantic_probe: probe/* records tests/support/semantic_probe.rs, a test-only model that is not ported.
// Where its golden equals the production golden for the same input, the port must reproduce the golden byte
// for byte. Where semantic_probe itself diverges from production, the divergence is pinned per row and field
// (PROBE_DIVERGENCES: `file#row.field` -> digest of the semantic_probe value) and the port must reproduce
// production there instead. Any other differing row, or a changed pinned value, fails.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { byteCompare } from "../src/shared/text";
import { generate, type Out } from "./import-golden-gen";
import { canon, GOLDENS, type Json } from "./import-golden-support";

/** Non-behavioural files: the layout description and the generator's list of unreachable functions. */
const METADATA = new Set(["LAYOUT.txt", "urls/unreachable.json"]);

/**
 * Row fields where the semantic_probe golden differs from the production golden (semantic_probe-only
 * behaviour): `file#row.field` -> first 16 hex digits of sha256 over the canonical semantic_probe value.
 */
const PROBE_DIVERGENCES: { [key: string]: string } = {
	"compare/adjacent.json#moodle_storage-L0077>moodle_storage-L0078.probe": "a06c257da789b0f7",
	"compare/adjacent.json#moodle_storage-L0078>moodle_storage-L0078.probe": "5db0e9d682767d59",
	"compare/adjacent.json#moodle_storage-L0078>moodle_storage-L0086.probe": "5db0e9d682767d59",
	"compare/adjacent.json#moodle_storage-L0090>moodle_storage-L0108.probe": "03252c446a523e1a",
	"compare/adjacent.json#moodle_storage-L0108>moodle_storage-L0108.probe": "fd12128b0f3b33da",
	"compare/adjacent.json#moodle_storage-L0108>moodle_storage-L0127.probe": "fd12128b0f3b33da",
	"compare/adjacent.json#moodle_storage-L0127-2>moodle_storage-L0127-2.probe": "e15ecc0b2b4ed8b3",
	"compare/adjacent.json#moodle_storage-L0127-2>moodle_storage-L0481.probe": "0d0e84ce97b0f85b",
	"compare/adjacent.json#moodle_storage-L0127>moodle_storage-L0127-2.probe": "e15ecc0b2b4ed8b3",
	"compare/adjacent.json#moodle_storage-L0127>moodle_storage-L0127.probe": "e15ecc0b2b4ed8b3",
	"probe/corpus.json#moodle_storage-L0078.synthetic": "29503ffa8fc6cf1c",
	"probe/corpus.json#moodle_storage-L0108.synthetic": "2850fe9c1145c702",
	"probe/corpus.json#moodle_storage-L0127-2.synthetic": "14b65b5dc0ab1276",
	"probe/corpus.json#moodle_storage-L0127.synthetic": "14b65b5dc0ab1276",
};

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

const same = (a: Json, b: Json) => canon(a) === canon(b);
const digest = (v: Json) => createHash("sha256").update(canon(v)).digest("hex").slice(0, 16);

/**
 * The bytes the port must produce for a probe-category golden file, or `undefined` for other files. Without
 * a pinned divergence these are the golden file's own bytes; with one, the file is re-serialised with just
 * the pinned fields set to production (`canonical` says whether that re-serialisation reproduces the golden
 * file, i.e. whether the file is byte-canonical). `found` collects every differing `file#row.field`.
 */
function expectedProbe(rel: string, found: Map<string, string>): { text: string; canonical: boolean } | undefined {
	const raw = fs.readFileSync(path.join(GOLDENS, rel), "utf8");
	let changed = false;
	/** Records the divergence of one row field; the pinned ones are replaced by production. */
	const field = (key: string, probe: Json | undefined, prod: Json | undefined, set: (v: Json | undefined) => void) => {
		if (probe !== undefined && prod !== undefined && same(probe, prod)) return;
		found.set(key, probe === undefined ? "absent" : digest(probe));
		if (key in PROBE_DIVERGENCES) {
			changed = true;
			set(prod);
		}
	};
	let parsed: Json;
	if (rel === "probe/corpus.json") {
		parsed = read(rel);
		const rows = obj(parsed);
		const prod = obj(read("sidecar/corpus.json"));
		for (const id of Object.keys(rows)) {
			const row = obj(rows[id] as Json);
			const want = obj(stripExtra(prod[id] as Json));
			for (const f of new Set([...Object.keys(row), ...Object.keys(want)])) {
				field(`${rel}#${id}.${f}`, row[f], want[f], (v) => (v === undefined ? delete row[f] : (row[f] = v)));
			}
		}
	} else if (rel === "compare/adjacent.json" || rel === "compare/pairs.json") {
		parsed = read(rel);
		for (const row of parsed as { [k: string]: Json }[]) {
			const id = rel === "compare/adjacent.json" ? `${row.old as string}>${row.new as string}` : (row.name as string);
			field(`${rel}#${id}.probe`, row.probe, row.prod, (v) => (row.probe = v as Json));
		}
	} else if ((rel.startsWith("probe/") && rel !== "probe/functions.json") || rel === "saved/ial/semantic-probe.json") {
		parsed = read(rel);
		const prodRel = rel === "saved/ial/semantic-probe.json" ? "saved/ial/semantic-prod.json" : `sidecar/${rel.slice("probe/".length)}`;
		field(rel, parsed, stripExtra(read(prodRel)), (v) => (parsed = v as Json));
	} else return undefined;
	return changed ? { text: canon(parsed), canonical: canon(JSON.parse(raw) as Json) === raw } : { text: raw, canonical: true };
}

let out: Out;
const golden: string[] = [];
const layout = fs.readFileSync(path.join(GOLDENS, "LAYOUT.txt"), "utf8");
const categories = [...new Set([...layout.matchAll(/^([a-z]+)\//gm)].map((m) => m[1] as string))].filter((c) => c !== "corpus");

beforeAll(() => {
	out = generate().out;
	walk(GOLDENS, GOLDENS, golden);
}, 600_000);

describe("import goldens", () => {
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
				const probe = expectedProbe(rel, new Map());
				if (probe !== undefined && !probe.canonical) failures.push(`NONCANONICAL ${rel}`);
				const expected = probe?.text ?? fs.readFileSync(path.join(GOLDENS, rel), "utf8");
				const got = new TextDecoder().decode(actual);
				if (got !== expected || Buffer.compare(Buffer.from(expected), Buffer.from(actual)) !== 0) failures.push(`DIFFERS ${rel}${firstLine(expected, got)}`);
			}
			for (const rel of out.keys()) if (rel.startsWith(`${category}/`) && !golden.includes(rel)) failures.push(`STALE ${rel}`);
			console.log(`${category}: ${files.length - failures.filter((f) => !f.startsWith("STALE")).length}/${files.length} matched`);
			expect(failures).toEqual([]);
		});
	}

	it("semantic_probe divergences from production are exactly the pinned rows and fields", () => {
		const found = new Map<string, string>();
		for (const rel of golden) expectedProbe(rel, found);
		expect(Object.fromEntries([...found].sort(([a], [b]) => byteCompare(a, b)))).toEqual(PROBE_DIVERGENCES);
	});
});

function firstLine(expected: string, actual: string): string {
	const e = expected.split("\n");
	const a = actual.split("\n");
	let i = 0;
	while (i < e.length && e[i] === a[i]) i++;
	return ` (line ${i + 1}: expected ${JSON.stringify((e[i] ?? "").slice(0, 300))} got ${JSON.stringify((a[i] ?? "").slice(0, 300))})`;
}
