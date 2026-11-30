// TypeScript mirror of tools/rust-golden/src/{main,prod,probe,json_impl,json_more,urls}.rs: produces the
// same file tree (relative path -> bytes) from the TS port, so the golden test can compare byte for byte.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	cycleSourceLinks,
	fragment,
	relativeLink,
	renderActivity,
	renderCourse,
	renderCourseWithHubs,
	renderSectionHub,
	resolveLocalFiles,
} from "../src/import/markdown";
import { type Activity, type ActivityKind, type Course, cloneCourse, type LinkMap } from "../src/import/model";
import { applyActivityHtml, applySectionHtml, readCourseHtml, readFrontpage, readSavedCourse } from "../src/import/moodle";
import { attr, classes, parseDocument, select, selectFirst } from "../src/import/dom";
import * as m from "../src/import/refresh";
import { byteCompare, isAsciiDigits, lastSegment, sortedKeys, utf8 } from "../src/shared/text";
import { parseUrl } from "../src/shared/url";
import { newSubject } from "../src/storage/manifest";
import {
	activityJson,
	attempt,
	COURSE,
	canon,
	courseJson,
	diagJson,
	directJson,
	FIXTURES,
	GOLDENS,
	type Input,
	type Json,
	loadInputs,
	ORIGIN,
	sectionJson,
	synActivity,
	synCourse,
} from "./import-golden-support";

export type Out = Map<string, Uint8Array>;
const putText = (out: Out, p: string, s: string) => put(out, p, utf8(s));
const putJson = (out: Out, p: string, v: Json) => putText(out, p, canon(v));
function put(out: Out, p: string, bytes: Uint8Array): void {
	if (out.has(p)) throw new Error(`duplicate output ${p}`);
	out.set(p, bytes);
}
const res = <T>(f: () => T, ok: (v: T) => Json): Json => {
	const r = attempt(f);
	return "ok" in r ? { ok: ok(r.ok) } : { error: r.error };
};

// ---------- json_impl.rs ----------

const SIMPLE_TAG: Readonly<Record<string, string>> = {
	paragraph: "Paragraph",
	quote: "Quote",
	"unordered-list": "UnorderedList",
	"list-item": "ListItem",
	"definition-list": "DefinitionList",
	"definition-term": "DefinitionTerm",
	"definition-description": "DefinitionDescription",
	table: "Table",
	row: "Row",
	break: "Break",
	rule: "Rule",
	deleted: "Deleted",
};
function tagJson(t: m.StudyTag): Json {
	if (t.tag === "heading") return { Heading: t.level };
	if (t.tag === "ordered-list") return { OrderedList: t.start };
	if (t.tag === "cell") return { Cell: { rowspan: t.rowspan, colspan: t.colspan } };
	if (t.tag === "header-cell") return { HeaderCell: { rowspan: t.rowspan, colspan: t.colspan } };
	return SIMPLE_TAG[t.tag] as string;
}
function targetJson(t: m.LinkTarget): Json {
	return t.kind === "web"
		? { Web: { url_without_fragment: t.url_without_fragment, fragment: t.fragment } }
		: { Moodle: { owner_id: t.owner_id, endpoint: t.endpoint, fragment: t.fragment } };
}
function tokenJson(t: m.StudyToken): Json {
	switch (t.type) {
		case "start":
			return { Start: tagJson(t.tag) };
		case "end":
			return { End: tagJson(t.tag) };
		case "text":
			return { Text: t.text };
		case "code":
			return { Code: { block: t.block, language: t.language, text: t.text } };
		case "anchor":
			return { Anchor: t.id };
		case "link-start":
			return { LinkStart: targetJson(t.target) };
		case "link-end":
			return "LinkEnd";
		case "image":
			return { Image: { target: targetJson(t.target), alt: t.alt } };
	}
}
function obsJson(o: m.StudyObservation): Json {
	const blocks: { [k: string]: Json } = {};
	for (const k of sortedKeys(o.blocks)) {
		const b = o.blocks.get(k) as m.StudyBlock;
		blocks[k] = {
			source_id: b.source_id,
			source_kind: b.source_kind,
			surface: b.surface,
			generated_target: b.generated_target === null ? null : targetJson(b.generated_target),
			payload: b.payload.map(tokenJson),
		};
	}
	return {
		owner_source_id: o.owner_source_id,
		kind: o.kind,
		blocks,
		organisation: o.organisation.map((r) => ({ source_id: r.source_id, title: r.title, section_id: r.section_id, position: r.position })),
	};
}
const projJson = (p: m.Projection): Json => ("known" in p ? { known: obsJson(p.known) } : { unknown: p.unknown });
const cmpJson = (c: m.ContentComparison): Json => (c.verdict === "Unknown" ? { verdict: "Unknown", reason: c.reason } : { verdict: c.verdict });
function legacyJson(l: m.LegacyEvidence): Json {
	const retained: { [k: string]: Json } = {};
	for (const k of sortedKeys(l.retained)) retained[k] = (l.retained.get(k) as m.StudyToken[]).map(tokenJson);
	return { retained, complete: l.complete === null ? null : obsJson(l.complete), gaps: l.gaps };
}
const observeActivity = (a: Activity) => m.observeNote({ activity: a }, true);
const observeRoot = (c: Course) => m.observeNote({ root: c }, true);
function verdict(a: m.Projection, b: m.Projection): m.ContentComparison {
	if ("known" in a && "known" in b) return m.compareKnown(a.known, b.known);
	return { verdict: "Unknown", reason: "unknown" in a ? a.unknown : (b as { unknown: m.UnknownReason }).unknown };
}
function legacyEntry(md: string | null, kind: m.SemanticKind, owner: string, now: m.Projection): Json {
	if (md === null) return null;
	const r = m.tryReason(() => m.projectLegacy(utf8(md), kind, owner, null));
	if ("err" in r) return { error: r.err };
	const vsNew = "known" in now ? cmpJson(m.compareLegacy(r.ok, now.known)) : { verdict: "Unknown", reason: now.unknown };
	return { evidence: legacyJson(r.ok), vs_new: vsNew };
}
function activityEntry(a: Activity, md: string | null): [m.Projection, { [k: string]: Json }] {
	const p = observeActivity(a);
	return [p, { projection: projJson(p), self_verdict: cmpJson(verdict(p, p)), legacy: legacyEntry(md, "activity", a.source.id, p) }];
}
function rootEntry(c: Course, md: string | null): [m.Projection, { [k: string]: Json }] {
	const p = observeRoot(c);
	return [p, { projection: projJson(p), self_verdict: cmpJson(verdict(p, p)), legacy: legacyEntry(md, "root", c.source.id, p) }];
}
const projSummary = (p: m.Projection) => ("known" in p ? "known" : `unknown:${p.unknown}`);
function pairEntry(old: Activity, now: Activity, oldMd: string): Json {
	const po = observeActivity(old);
	const pn = observeActivity(now);
	return { old: projSummary(po), new: projSummary(pn), verdict: cmpJson(verdict(po, pn)), legacy: legacyEntry(oldMd, "activity", old.source.id, pn) };
}

// ---------- prod.rs extra ----------

const text = (b: Uint8Array) => new TextDecoder().decode(b);
function decodeReport(o: m.StudyObservation, bytes: Uint8Array, artifact: string, owner: string, kind: m.SemanticKind, publication: string): Json {
	const r = m.tryReason(() => m.decodeObservation(bytes, artifact, owner, kind, publication));
	if ("err" in r) return { error: r.err };
	return m.observationEq(r.ok, o) ? { ok: "equal" } : { ok: "different", observation: obsJson(r.ok) };
}
function extra(p: m.Projection): [Json, Uint8Array | null] {
	if (!("known" in p)) return [{ sidecar: null }, null];
	const o = p.known;
	const artifact = o.owner_source_id;
	const owner = o.owner_source_id;
	const enc = m.tryReason(() => m.encodeObservation(o, artifact, "version:1"));
	if ("err" in enc) return [{ encode_error: enc.err }, null];
	const bytes = enc.ok;
	const t = text(bytes);
	const other: m.SemanticKind = o.kind === "root" ? "activity" : "root";
	const tampered = utf8(t.replaceAll(m.FORMAT, "future-v9"));
	const decode: { [k: string]: Json } = {
		roundtrip: decodeReport(o, bytes, artifact, owner, o.kind, "version:1"),
		"wrong-artifact": decodeReport(o, bytes, `${artifact}x`, owner, o.kind, "version:1"),
		"wrong-owner": decodeReport(o, bytes, artifact, `${owner}x`, o.kind, "version:1"),
		"wrong-kind": decodeReport(o, bytes, artifact, owner, other, "version:1"),
		"wrong-publication": decodeReport(o, bytes, artifact, owner, o.kind, "version:2"),
		"bad-publication": decodeReport(o, bytes, artifact, owner, o.kind, "bad"),
		"candidate-publication": decodeReport(o, bytes, artifact, owner, o.kind, "candidate:candidate-1"),
		truncated: decodeReport(o, bytes.subarray(0, Math.floor(bytes.length / 2)), artifact, owner, o.kind, "version:1"),
		empty: decodeReport(o, new Uint8Array(), artifact, owner, o.kind, "version:1"),
		"not-utf8": decodeReport(o, new Uint8Array([0xff, 0xfe]), artifact, owner, o.kind, "version:1"),
		"future-format": decodeReport(o, tampered, artifact, owner, o.kind, "version:1"),
	};
	const cand = m.tryReason(() => m.encodeObservation(o, artifact, "candidate:candidate-1"));
	const candidate: Json =
		"err" in cand
			? { error: cand.err }
			: { bytes: cand.ok.length, toml: text(cand.ok), roundtrip: decodeReport(o, cand.ok, artifact, owner, o.kind, "candidate:candidate-1") };
	const bad: { [k: string]: Json } = {};
	for (const publication of ["bad", "version:0", "version:", "candidate:candidate-0", "candidate:1", "version:-1", ""]) {
		const r = m.tryReason(() => m.encodeObservation(o, artifact, publication));
		bad[publication] = "err" in r ? { error: r.err } : { ok_bytes: r.ok.length };
	}
	return [
		{
			sidecar: {
				format: m.FORMAT,
				artifact,
				publication: "version:1",
				bytes: bytes.length,
				toml: t,
				decode,
				candidate,
				encode_publication: bad,
			},
		},
		bytes,
	];
}

// ---------- json_more.rs ----------

function activityFull(a: Activity, md: string | null, prod: boolean): [Json, Uint8Array | null] {
	const [p, v] = activityEntry(a, md);
	if (!prod) return [v, null];
	const [x, bytes] = extra(p);
	v.extra = x;
	return [v, bytes];
}
function rootFull(c: Course, md: string | null, prod: boolean): [Json, Uint8Array | null] {
	const [p, v] = rootEntry(c, md);
	if (!prod) return [v, null];
	const [x, bytes] = extra(p);
	v.extra = x;
	return [v, bytes];
}
function courseValue(c: Course, rootMd: string | null, actMd: Map<string, string>, prod: boolean): [Json, [string, Uint8Array][]] {
	const raws: [string, Uint8Array][] = [];
	const [root, rb] = rootFull(c, rootMd, prod);
	if (rb !== null) raws.push(["root", rb]);
	const acts: { [k: string]: Json } = {};
	for (const a of c.sections.flatMap((s) => s.activities)) {
		const cm = lastSegment(a.source.id);
		const [v, b] = activityFull(a, actMd.get(cm) ?? null, prod);
		if (b !== null) raws.push([cm, b]);
		acts[cm] = v;
	}
	return [{ root, activities: acts }, raws];
}

function targetCases(): Json {
	const BASE = "https://moodle.vut.cz/mod/page/view.php?id=712826";
	const OWNER = "moodle:https://moodle.vut.cz:course:302503:cm:712826";
	const rows: Json[] = [];
	const add = (name: string, base: string, href: string, owner: string, kind: ActivityKind) => {
		const r = m.tryReason(() => m.target(base, href, owner, kind));
		rows.push({ name, base, href, owner, kind, result: "err" in r ? { error: r.err } : { ok: targetJson(r.ok) } });
	};
	const hrefs: [string, string][] = [
		["self", BASE],
		["forceview", `${BASE}&forceview=1`],
		["forceview-first", "https://moodle.vut.cz/mod/page/view.php?forceview=1&id=712826"],
		["fragment", `${BASE}#authored`],
		["empty-fragment", `${BASE}#`],
		["wrong-cm", "https://moodle.vut.cz/mod/page/view.php?id=999&forceview=1"],
		["wrong-origin", "https://other.example/mod/page/view.php?id=712826&forceview=1"],
		["wrong-type", "https://moodle.vut.cz/mod/folder/view.php?id=712826&forceview=1"],
		["unknown-query", `${BASE}&x=1`],
		["duplicate-id", `${BASE}&id=712826&forceview=1`],
		["pluginfile", "https://moodle.vut.cz/pluginfile.php/a.pdf?forcedownload=1"],
		["sesskey", `${BASE}&sesskey=abc`],
		["token-upper", `${BASE}&TOKEN=abc`],
		["javascript", "javascript:evil()"],
		["userinfo", "https://u:p@moodle.vut.cz/a"],
		["ftp", "ftp://moodle.vut.cz/a"],
		["relative", "view.php?id=712826&forceview=1"],
		["relative-fragment", "#frag"],
		["control-char", "https://moodle.vut.cz/a\u0001b"],
		["empty", ""],
		["non-ascii", "https://moodle.vut.cz/mod/page/view.php?id=712826&q=č"],
		["plus-tilde", "https://x.example/a?q=a+b~c"],
		["percent", "https://x.example/a%20b?q=%41"],
		["long-fragment", `${BASE}#${"a".repeat(4097)}`],
		["long-url", `https://x.example/${"a".repeat(16384)}`],
	];
	for (const [name, href] of hrefs) add(name, BASE, href, OWNER, "page");
	for (const [name, kind] of [
		["kind-assignment", "assignment"],
		["kind-label", "label"],
		["kind-link-only", "link-only"],
	] as const)
		add(name, BASE, BASE, OWNER, kind);
	add("owner-other-cm", BASE, BASE, "moodle:https://moodle.vut.cz:course:302503:cm:999", "page");
	add("owner-empty", BASE, BASE, "", "page");
	add(
		"base-other-type",
		"https://moodle.vut.cz/mod/resource/view.php?id=5",
		"https://moodle.vut.cz/mod/resource/view.php?id=5&forceview=1",
		"moodle:https://moodle.vut.cz:course:302503:cm:5",
		"resource",
	);
	add("base-invalid", "not a url", "a", OWNER, "page");
	return rows;
}

function legacyBytesCases(activityOwner: string, rootOwner: string, activityMd: string): Json {
	const rows: Json[] = [];
	const add = (name: string, bytes: Uint8Array, kind: m.SemanticKind, owner: string) => {
		const r = m.tryReason(() => m.projectLegacy(bytes, kind, owner, null));
		rows.push({ name, kind, owner, bytes_len: bytes.length, result: "err" in r ? { error: r.err } : { ok: legacyJson(r.ok) } });
	};
	const b = utf8;
	add("empty", new Uint8Array(), "activity", activityOwner);
	add("nul", new Uint8Array([0]), "activity", activityOwner);
	add("invalid-utf8", new Uint8Array([255]), "activity", activityOwner);
	add("malformed-scaffold", b("# title\n"), "activity", activityOwner);
	add("activity-md", b(activityMd), "activity", activityOwner);
	add("activity-md-foreign-owner", b(activityMd), "activity", "moodle:https://moodle.vut.cz:course:999:cm:999");
	add("activity-md-as-binary", b(activityMd), "binary", activityOwner);
	add("activity-md-as-root", b(activityMd), "root", rootOwner);
	add("over-input-limit", new Uint8Array(10 * 1024 * 1024 + 1).fill(0x20), "root", rootOwner);
	const cm = lastSegment(activityOwner);
	const note = (body: string) => b(`<a id="cm-${cm}"></a>\n\n# Note\n\n${body}`);
	add("note-paragraphs", note("hello   world\n\nsecond paragraph\n"), "activity", activityOwner);
	add("note-code", note("```\nlet x  = 1;\n```\n"), "activity", activityOwner);
	add("note-code-and-text", note("intro\n\n```\ncode\n```\n\noutro\n"), "activity", activityOwner);
	add("note-subheading", note("## Sub\n\ntext\n"), "activity", activityOwner);
	add("note-markup", note("a *b* c\n"), "activity", activityOwner);
	add("note-bullet", note("- a\n"), "activity", activityOwner);
	add("note-wrong-anchor", b('<a id="cm-1"></a>\n\n# Note\n\ntext\n'), "activity", activityOwner);
	const root = (body: string) => b(`# Root\n\n${body}`);
	const sec = '<a id="section-1"></a>\n\n## Section\n\n';
	const item = (i: number, href: string) => `<a id="cm-${i}"></a>\n\n### [Read](${href})\n\n`;
	add("root-one-link", root(`${sec}${item(1, "https://external.example/A")}`), "root", rootOwner);
	add("root-two-links", root(`${sec}${item(1, "https://external.example/A#one")}${item(2, "https://external.example/B")}`), "root", rootOwner);
	add("root-duplicate-cm", root(`${sec}${item(1, "https://external.example/A")}${item(1, "https://external.example/A")}`), "root", rootOwner);
	add("root-moodle-host", root(`${sec}${item(1, "https://moodle.vut.cz/mod/page/view.php?id=1")}`), "root", rootOwner);
	add("root-bad-url", root(`${sec}${item(1, "not a url")}`), "root", rootOwner);
	add("root-secret-url", root(`${sec}${item(1, "https://x.example/?token=1")}`), "root", rootOwner);
	add("root-no-items", root(sec), "root", rootOwner);
	add("root-cm-before-section", root(item(1, "https://external.example/A")), "root", rootOwner);
	add("root-duplicate-section", root(`${sec}${sec}`), "root", rootOwner);
	add("root-title-only", b("# Root\n"), "root", rootOwner);
	add("root-no-title", b("text\n"), "root", rootOwner);
	return rows;
}

function sharedFunctions(activityOwner: string, rootOwner: string, md: string): { [k: string]: Json } {
	return { target: targetCases(), project_legacy: legacyBytesCases(activityOwner, rootOwner, md) };
}

function prodFunctions(activityOwner: string, rootOwner: string, md: string): Json {
	return { ...sharedFunctions(activityOwner, rootOwner, md), constants: { INPUT_LIMIT: m.INPUT_LIMIT, SIDECAR_LIMIT: m.SIDECAR_LIMIT, FORMAT: m.FORMAT } };
}

// ---------- probe.rs functions (the semantic_probe seams, re-expressed on the production module) ----------

export const PROBE = { INPUT: 10485760, SIDECAR: 33554432, STRING: 1048576, BLOCKS: 10000, TOKENS: 100000, DEPTH: 128, URL: 16384, ID: 4096, LANGUAGE: 128 };

export function qualifyHistory(
	bytes: Uint8Array,
	o: m.StudyObservation,
	format: string,
	artifact: string,
	publication: string,
	expectedArtifact: string,
	expectedPublication: string,
): { ok: m.HistoricalProof } | { err: m.UnknownReason } {
	if (bytes.length > PROBE.INPUT) return { err: "ResourceLimit" };
	if (format !== "study-source-v1") return { err: "UnsupportedFormat" };
	if (artifact !== expectedArtifact || publication !== expectedPublication || !publication.startsWith("version:")) return { err: "ForeignEvidence" };
	const invalid = m.validate(o);
	if (invalid !== null) return { err: invalid };
	return { ok: m.boundHistory(bytes, structuredClone(o)) };
}
function compareBinary(old: Uint8Array | null, now: Uint8Array, observed: boolean): m.ContentComparison {
	if (!observed) return { verdict: "Unknown", reason: "IncompleteContent" };
	if (old === null) return { verdict: "Unknown", reason: "MissingHistory" };
	return old.length === now.length && old.every((x, i) => x === now[i]) ? { verdict: "Same" } : { verdict: "Changed" };
}
const sidecarBudget = (encoded: number, decoded: number): m.UnknownReason | null =>
	encoded > PROBE.SIDECAR || decoded > PROBE.SIDECAR ? "ResourceLimit" : null;

export function probeFunctions(a: Activity, rootOwner: string, md: string): Json {
	const p = observeActivity(a);
	if (!("known" in p)) return { error: "setup", projection: projJson(p) };
	const o = p.known;
	const legacyResult = (bytes: Uint8Array, kind: m.SemanticKind, owner: string, proof: m.HistoricalProof) =>
		m.tryReason(() => m.projectLegacy(bytes, kind, owner, proof));
	const quals: Json[] = [];
	for (const [name, artifact, publication, format] of [
		["ok", "artifact-A", "version:1", "study-source-v1"],
		["swapped-version", "artifact-A", "version:2", "study-source-v1"],
		["foreign-artifact", "artifact-B", "version:1", "study-source-v1"],
		["candidate-not-proof", "artifact-A", "candidate:candidate-1", "study-source-v1"],
		["future-format", "artifact-A", "version:1", "future-v9"],
	] as const) {
		const q = qualifyHistory(utf8(md), o, format, artifact, publication, "artifact-A", "version:1");
		let result: Json;
		if ("ok" in q) {
			const bridge = legacyResult(utf8(md), "activity", a.source.id, q.ok);
			result = "ok" in bridge ? { qualified: true, bridge: legacyJson(bridge.ok), vs_self: cmpJson(m.compareLegacy(bridge.ok, o)) } : { qualified: true, bridge_error: bridge.err };
		} else result = { error: q.err };
		quals.push({ name, artifact, publication, format, result });
	}
	const proof = qualifyHistory(utf8(md), o, "study-source-v1", "artifact-A", "version:1", "artifact-A", "version:1");
	if ("ok" in proof) {
		const okOr = (r: { ok: unknown } | { err: m.UnknownReason }): Json => ("ok" in r ? "ok" : { error: r.err });
		quals.push({ name: "different-bytes", result: okOr(legacyResult(utf8(`${md}x`), "activity", a.source.id, proof.ok)) });
		quals.push({ name: "different-owner", result: okOr(legacyResult(utf8(md), "activity", "moodle:https://moodle.vut.cz:course:1:cm:2", proof.ok)) });
		quals.push({ name: "different-kind", result: okOr(legacyResult(utf8(md), "root", a.source.id, proof.ok)) });
	}
	const big = new Uint8Array(PROBE.INPUT + 1).fill(0x20);
	const ov = qualifyHistory(big, o, "study-source-v1", "artifact-A", "version:1", "artifact-A", "version:1");
	quals.push({ name: "oversize-bytes", result: "ok" in ov ? "ok" : { error: ov.err } });
	const pdf = utf8("PDF");
	const binary: Json[] = (
		[
			["exact", pdf, pdf, true],
			["change", pdf, utf8("NEW"), true],
			["missing-history", null, pdf, true],
			["not-observed", pdf, pdf, false],
			["not-observed-no-history", null, new Uint8Array(), false],
			["empty-vs-empty", new Uint8Array(), new Uint8Array(), true],
		] as const
	).map(([name, old, now, observed]) => ({ name, verdict: cmpJson(compareBinary(old, now, observed)) }));
	const budget: Json[] = [];
	for (const n of [PROBE.SIDECAR - 1, PROBE.SIDECAR, PROBE.SIDECAR + 1]) {
		for (const [encoded, decoded] of [
			[n, 0],
			[0, n],
		] as const) {
			const r = sidecarBudget(encoded, decoded);
			budget.push({ encoded, decoded, result: r === null ? "ok" : { error: r } });
		}
	}
	return { ...sharedFunctions(a.source.id, rootOwner, md), qualify_history: quals, compare_binary: binary, sidecar_budget: budget, constants: PROBE };
}

// ---------- main.rs ----------

function resCourse(f: () => Course): Json {
	return res(f, (c) => courseJson(c));
}

function markers(html: string): { course: string | null; cmid: string | null; sections: string[] } {
	const { doc } = parseDocument(html);
	const body = selectFirst(doc, "body");
	const cls = body === undefined ? [] : classes(body);
	const num = (prefix: string) => {
		for (const c of cls) {
			if (!c.startsWith(prefix)) continue;
			const n = c.slice(prefix.length);
			if (n !== "" && isAsciiDigits(n)) return n;
		}
		return null;
	};
	const sections: string[] = [];
	for (const e of select(doc, ".course-content [data-for='section'][data-id]")) {
		const id = attr(e, "data-id") as string;
		if (id !== "" && isAsciiDigits(id) && !sections.includes(id)) sections.push(id);
	}
	return { course: num("course-"), cmid: num("cmid-"), sections };
}

function readers(html: string, ial: Course): [Json, Course | null] {
	const mk = markers(html);
	const cid = mk.course ?? COURSE;
	const url = `${ORIGIN}/course/view.php?id=${cid}`;
	const attempts: Json[] = [];
	let r = attempt(() => readCourseHtml(html, url, null));
	attempts.push({ code: null, result: "ok" in r ? { ok: courseJson(r.ok) } : { error: r.error } });
	if ("error" in r && r.error.includes("supply --code")) {
		r = attempt(() => readCourseHtml(html, url, "TST"));
		attempts.push({ code: "TST", result: "ok" in r ? { ok: courseJson(r.ok) } : { error: r.error } });
	}
	const selfc = "ok" in r ? r.ok : null;
	const bases: [string, Course][] = [["ial", ial]];
	if (selfc !== null) bases.push(["self", selfc]);
	const activity: Json[] = [];
	const section: Json[] = [];
	for (const [name, base] of bases) {
		let a: Json;
		if (mk.cmid === null) a = { skipped: "no cmid body marker" };
		else {
			const found = base.sections.flatMap((s) => s.activities).find((x) => x.source.id.endsWith(`:cm:${mk.cmid}`));
			if (found === undefined) a = { skipped: "no activity with this cmid in the base course" };
			else {
				const c = cloneCourse(base);
				const id = found.source.id;
				const ar = attempt(() => applyActivityHtml(c, found.source.url, html));
				if ("ok" in ar) {
					const upd = c.sections.flatMap((s) => s.activities).find((x) => x.source.id === id);
					a = { ok: upd === undefined ? null : activityJson(upd), direct_files: directJson(c) };
				} else a = { error: ar.error };
			}
		}
		activity.push({ base: name, result: a });
		if (mk.sections.length === 0) section.push({ base: name, result: { skipped: "no section markers" } });
		for (const sid of mk.sections) {
			const surl = `${ORIGIN}/course/section.php?id=${sid}`;
			const c = cloneCourse(base);
			const sr = attempt(() => applySectionHtml(c, surl, html));
			let v: Json;
			if ("ok" in sr) {
				const upd = c.sections.find((s) => s.source.id.endsWith(`:section:${sid}`));
				v = { ok: upd === undefined ? null : sectionJson(upd), direct_files: directJson(c) };
			} else v = { error: sr.error };
			section.push({ base: name, section: sid, result: v });
		}
	}
	const front = res(
		() => readFrontpage(html, `${ORIGIN}/local/customfrontpage/index.php`),
		(terms) => terms.map((t) => ({ title: t.title, courses: t.courses.map((c) => ({ url: c.url, title: c.title, code: c.code })) })),
	);
	return [
		{
			markers: { course: mk.course, cmid: mk.cmid, sections: mk.sections },
			course_url: url,
			read_course_html: attempts,
			apply_activity_html: activity,
			apply_section_html: section,
			read_frontpage: front,
		},
		selfc,
	];
}

function putMd(out: Out, errors: Map<string, string>, id: string, suffix: string, f: () => string): string | null {
	const r = attempt(f);
	if ("ok" in r) {
		putText(out, `markdown/${id}.${suffix}.mkgold`, r.ok);
		return r.ok;
	}
	errors.set(`${id}.${suffix}`, r.error);
	return null;
}

function syntheticMarkdown(out: Out, errors: Map<string, string>, id: string, html: string): void {
	const act = synActivity(html);
	const course = synCourse(html);
	const none: LinkMap = new Map();
	const hubPath = "Hubs/section-1.md";
	const hubs = new Map([[course.sections[0]?.source.id as string, hubPath]]);
	const links: LinkMap = new Map([[act.source.url, "Notes/page.md"]]);
	putMd(out, errors, id, "fragment", () => fragment(html, course.source.url, "IAL.md", none));
	putMd(out, errors, id, "activity", () => renderActivity(act, "index.md", none));
	putMd(out, errors, id, "root", () => renderCourse(course, "IAL.md", none));
	putMd(out, errors, id, "root-hubs", () => renderCourseWithHubs(course, "IAL.md", links, hubs));
	putMd(out, errors, id, "section-hub", () => renderSectionHub(course, course.sections[0] as Course["sections"][number], hubPath, "IAL.md", links));
}

function cyclesValue(c: Course): Json {
	const r = attempt(() => cycleSourceLinks(c));
	if (!("ok" in r)) return { error: r.error };
	const g: { [k: string]: Json } = {};
	for (const k of sortedKeys(r.ok.blocked)) g[k] = [...(r.ok.blocked.get(k) as Set<string>)].sort(byteCompare);
	return { graph: g, diagnostics: r.ok.diagnostics.map(diagJson) };
}

function courseOutputs(out: Out, errors: Map<string, string>, id: string, c: Course, fileLinks: LinkMap, raw: boolean): [Json, Json] {
	const none: LinkMap = new Map();
	const links: LinkMap = new Map(fileLinks);
	const hubs = new Map<string, string>();
	for (const s of c.sections) {
		hubs.set(s.source.id, `Hubs/${lastSegment(s.source.id)}.md`);
		for (const a of s.activities) if (a.kind !== "label" && a.kind !== "link-only") links.set(a.source.url, `Notes/${lastSegment(a.source.id)}.md`);
	}
	const rootMd = putMd(out, errors, id, "course", () => renderCourse(c, "IAL.md", none));
	putMd(out, errors, id, "course-linked", () => renderCourse(c, "IAL.md", links));
	putMd(out, errors, id, "course-hubs", () => renderCourseWithHubs(c, "IAL.md", links, hubs));
	for (const s of c.sections) putMd(out, errors, id, `hub-${lastSegment(s.source.id)}`, () => renderSectionHub(c, s, hubs.get(s.source.id) as string, "IAL.md", links));
	const actMd = new Map<string, string>();
	for (const a of c.sections.flatMap((s) => s.activities)) {
		const cm = lastSegment(a.source.id);
		const plain = putMd(out, errors, id, `activity-${cm}`, () => renderActivity(a, "index.md", none));
		if (plain !== null) actMd.set(cm, plain);
		putMd(out, errors, id, `activity-linked-${cm}`, () => renderActivity(a, `Notes/${cm}.md`, links));
	}
	const [pv, praws] = courseValue(c, rootMd, actMd, true);
	const [qv] = courseValue(c, rootMd, actMd, false);
	if (raw) for (const [name, bytes] of praws) put(out, `sidecar/${id}/${name}.sidecar`, bytes);
	return [pv, qv];
}

function savedCollection(out: Out, errors: Map<string, string>): void {
	const dir = path.join(os.tmpdir(), `fpt-golden-saved-ts-${process.pid}`);
	fs.rmSync(dir, { recursive: true, force: true });
	const write = (p: string, bytes: Uint8Array | string) => {
		const full = path.join(dir, p);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, bytes);
	};
	const read = (n: string) => fs.readFileSync(path.join(FIXTURES, n));
	try {
		write("course.html", read("ial-course.html"));
		write("Přednášky/section.html", read("ial-section.html"));
		write("Přednášky/Prezentace k přednáškám/activity.html", read("ial-presentations.html"));
		write("Domácí úlohy/Zadání_1_domácí_úlohy/activity.html", read("ial-assignment.html"));
		for (const name of ["01_2026_Uvod_a_slozitost.pdf", "02_2026_ADT_seznamy.pdf", "03_2026_Zasobnik_fronta.pdf"]) {
			write(`Přednášky/Prezentace k přednáškám/${name}`, `%PDF-1.4\n${name}\n`);
		}
		const canonDir = fs.realpathSync(dir);
		const first = attempt(() => readSavedCourse(path.join(canonDir, "course.html"), null));
		putJson(out, "saved/ial/model.json", "ok" in first ? { ok: courseJson(first.ok, canonDir) } : { error: first.error });
		if (!("ok" in first)) return;
		const c = first.ok;
		const doc = newSubject("IAL", "Algoritmy");
		const resolve = (course: Course): [Json, LinkMap] => {
			const r = attempt(() => resolveLocalFiles(course, canonDir, doc));
			if (!("ok" in r)) return [{ error: r.error }, new Map()];
			const map: { [k: string]: Json } = {};
			for (const k of sortedKeys(r.ok.map)) map[k] = r.ok.map.get(k) as string;
			return [{ map, diagnostics: r.ok.diagnostics.map(diagJson) }, r.ok.map];
		};
		const [resolved, map] = resolve(c);
		putJson(out, "saved/ial/resolve.json", resolved);
		write("Přednášky/Samostudium/Opora-IAL-2014-verze-14-N.pdf", "mine");
		write("Přednášky/Prezentace k přednáškám/duplicate/01_2026_Uvod_a_slozitost.pdf", "different");
		putJson(out, "saved/ial/resolve-ambiguous.json", resolve(c)[0]);
		putJson(out, "saved/ial/cycles.json", cyclesValue(c));
		const target = c.sections[1]?.activities[0];
		if (target !== undefined && target.detail_html !== null) target.detail_html += `<a href='${c.source.url}'>course</a>`;
		putJson(out, "saved/ial/cycles-with-root-link.json", cyclesValue(c));
		const again = readSavedCourse(path.join(canonDir, "course.html"), null);
		const [pv, qv] = courseOutputs(out, errors, "saved-ial", again, map, true);
		putJson(out, "saved/ial/semantic-prod.json", pv);
		putJson(out, "saved/ial/semantic-probe.json", qv);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

function pairValue(aHtml: string, bHtml: string): { [k: string]: Json } {
	const old = synActivity(aHtml);
	const now = synActivity(bHtml);
	const none: LinkMap = new Map();
	const oldMd = attempt(() => renderActivity(old, "index.md", none));
	const newMd = attempt(() => renderActivity(now, "index.md", none));
	const fa = attempt(() => fragment(aHtml, old.source.url, "index.md", none));
	const fb = attempt(() => fragment(bHtml, old.source.url, "index.md", none));
	const same = (x: typeof oldMd, y: typeof oldMd) => "ok" in x && "ok" in y && x.ok === y.ok;
	const md = "ok" in oldMd ? oldMd.ok : "";
	return {
		rendered_activity_equal: same(oldMd, newMd),
		fragment_equal: same(fa, fb),
		prod: pairEntry(old, now, md),
		probe: pairEntry(old, now, md),
	};
}

function comparisons(out: Out, inputs: Input[]): void {
	const pairs = JSON.parse(fs.readFileSync(path.join(GOLDENS, "corpus/pairs.json"), "utf8")) as { [k: string]: Json }[];
	const rows: Json[] = pairs.map((p) => {
		const v = pairValue(p.a as string, p.b as string);
		for (const k of ["group", "name", "source", "a", "b"]) v[k] = p[k] ?? null;
		return v;
	});
	putJson(out, "compare/pairs.json", rows);
	const adjacent: Json[] = [];
	inputs.forEach((inp, i) => {
		for (const [kind, j] of [
			["self", i],
			["next", (i + 1) % inputs.length],
		] as const) {
			const other = inputs[j] as Input;
			const v = pairValue(inp.html, other.html);
			v.old = inp.id;
			v.new = other.id;
			v.relation = kind;
			adjacent.push(v);
		}
	});
	putJson(out, "compare/adjacent.json", adjacent);
}

export function generate(): { out: Out; inputs: Input[] } {
	const out: Out = new Map();
	const corpus = new Map<string, { [k: string]: Json }>();
	const sink = (category: string, inp: Input, v: Json) => {
		if (inp.fixture) putJson(out, `${category}/${inp.id}.json`, v);
		else {
			let c = corpus.get(category);
			if (c === undefined) {
				c = {};
				corpus.set(category, c);
			}
			c[inp.id] = v;
		}
	};
	const errors = new Map<string, string>();
	const inputs = loadInputs();
	const ial = readCourseHtml(fs.readFileSync(path.join(FIXTURES, "ial-course.html"), "utf8"), `${ORIGIN}/course/view.php?id=${COURSE}`, null);
	const none: LinkMap = new Map();
	for (const inp of inputs) {
		const [readersV, selfc] = readers(inp.html, ial);
		sink("model", inp, { templated: inp.templated, readers: readersV });
		syntheticMarkdown(out, errors, inp.id, inp.html);
		const act = synActivity(inp.html);
		const crs = synCourse(inp.html);
		const actMd = attempt(() => renderActivity(act, "index.md", none));
		const rootMd = attempt(() => renderCourse(crs, "IAL.md", none));
		const aMd = "ok" in actMd ? actMd.ok : null;
		const rMd = "ok" in rootMd ? rootMd.ok : null;
		const sidecar: { [k: string]: Json } = { templated: inp.templated };
		sidecar.synthetic = { activity: activityFull(act, aMd, true)[0], root: rootFull(crs, rMd, true)[0] };
		const probe: { [k: string]: Json } = { templated: inp.templated };
		probe.synthetic = { activity: activityFull(act, aMd, false)[0], root: rootFull(crs, rMd, false)[0] };
		if (selfc !== null) {
			sink("cycles", inp, cyclesValue(selfc));
			const [p, q] = courseOutputs(out, errors, inp.id, selfc, none, inp.fixture);
			sidecar.course = p;
			probe.course = q;
		} else {
			sidecar.course = null;
			probe.course = null;
		}
		sink("sidecar", inp, sidecar);
		sink("probe", inp, probe);
	}
	for (const category of [...corpus.keys()].sort()) putJson(out, `${category}/corpus.json`, corpus.get(category) as Json);
	savedCollection(out, errors);
	comparisons(out, inputs);
	urlGoldens(out);
	const act = synActivity("<p>Synthetic</p>");
	const md = renderActivity(act, "index.md", none);
	const rootOwner = `moodle:${ORIGIN}:course:${COURSE}`;
	putJson(out, "probe/functions.json", probeFunctions(act, rootOwner, md));
	putJson(out, "refresh/functions.json", prodFunctions(act.source.id, rootOwner, md));
	const errs: { [k: string]: Json } = {};
	for (const k of sortedKeys(errors)) errs[k] = errors.get(k) as string;
	putJson(out, "markdown/errors.json", errs);
	return { out, inputs };
}

// ---------- urls.rs ----------

const DEFAULT = "https://moodle.vut.cz";
const attrEsc = (s: string) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

function candidates(url: string): string[] {
	const out: string[] = [];
	let run = "";
	for (const ch of [...url, " "]) {
		if (ch >= "0" && ch <= "9") run += ch;
		else if (run !== "") {
			if (!out.includes(run) && out.length < 6) out.push(run);
			run = "";
		}
	}
	for (const d of "0123456789") if (!out.includes(d)) out.push(d);
	return out;
}
function originOfUrl(url: string): string | undefined {
	const u = parseUrl(url);
	if (u === undefined) return undefined;
	return u.origin === "null" ? undefined : u.origin;
}
function coursePage(id: string, sections: [string, string][]): string {
	let s = `<html><body class="course-${id}"><div class="page-header-headings"><h1>Probe (IAL)</h1></div><div class="course-content">`;
	for (const [sid, summary] of sections) s += `<div data-for="section" data-id="${sid}" data-sectionname="S"><div class="summarytext">${summary}</div></div>`;
	return `${s}</div></body></html>`;
}
function routeA(origin: string, href: string): Json {
	const page = coursePage("7", [["5", `<a download href="${attrEsc(href)}">x</a>`]]);
	const r = attempt(() => readCourseHtml(page, `${origin}/course/view.php?id=7`, null));
	if (!("ok" in r)) return { error: r.error };
	const c = r.ok;
	const prefix = `${c.source.id}:file:`;
	const files: Json[] = sortedKeys(c.direct_files)
		.flatMap((k) => c.direct_files.get(k) ?? [])
		.map((f) => ({ url: f.source.url, key: f.source.id.startsWith(prefix) ? f.source.id.slice(prefix.length) : null, label: f.label }));
	return { files };
}
function frag(base: string, href: string, links: LinkMap): Json {
	return res(
		() => fragment(`<a href="${attrEsc(href)}">x</a>`, base, "IAL.md", links),
		(md) => md,
	);
}
const sectionUrl = (origin: string) => `${origin}/course/section.php?id=5`;

function cleanCases(): [string, string, string][] {
	const v: [string, string, string][] = [];
	const add = (group: string, hrefs: string[]) => {
		for (const h of hrefs) v.push([group, DEFAULT, h]);
	};
	add("absolute", [
		"https://moodle.vut.cz/",
		"http://moodle.vut.cz/",
		"HTTPS://MOODLE.VUT.CZ/Path",
		"https://moodle.vut.cz:443/a",
		"http://moodle.vut.cz:80/a",
		"https://moodle.vut.cz:8443/a",
		"http://moodle.vut.cz:443/a",
		"https://moodle.vut.cz./a",
		"https://moodle.vut.cz",
		"https://moodle.vut.cz?x=1",
		"https://moodle.vut.cz#f",
		"https://external.example/a/b.pdf",
		"https://EXTERNAL.example/%7Euser/",
		"https://127.0.0.1/a",
		"https://127.0.0.1:3000/a",
		"https://0x7f.1/a",
		"https://[::1]/a",
		"https://[::1]:8443/a",
		"https://[2001:db8::1]/a",
		"https://[2001:DB8:0:0:0:0:0:1]/a",
		"http://[::ffff:192.0.2.1]/a",
		"https://xn--hkyrky-ptac70bc.cz/a",
		"https://háčky.cz/a",
		"https://a.b/%",
		"https://moodle.vut.cz//a//b",
		"https://moodle.vut.cz/a/./b/../c",
		"https://moodle.vut.cz/a/%2e%2e/b",
		"https://moodle.vut.cz/a/%2E/b",
	]);
	add("rejected-or-odd-scheme", [
		"https://user@moodle.vut.cz/a",
		"https://user:pw@moodle.vut.cz/a",
		"https://:pw@moodle.vut.cz/a",
		"ftp://moodle.vut.cz/a",
		"javascript:alert(1)",
		"JavaScript:alert(1)",
		"mailto:a@b.cz",
		"data:text/plain,hi",
		"file:///etc/passwd",
		"blob:https://moodle.vut.cz/uuid",
		"tel:+420123",
		"about:blank",
		"ws://moodle.vut.cz/a",
		"wss://moodle.vut.cz/a",
		"http:",
		"https://",
		"http://:80/",
		"https://exa mple.com/",
		"https://moodle.vut.cz:99999/a",
		"https://moodle.vut.cz:abc/a",
		"https://[::1/a",
		"//external.example/a",
		"///a",
		"http:/moodle.vut.cz/a",
		"https:moodle.vut.cz/a",
		"https:a/b",
	]);
	add("whitespace-control", [
		"https://moodle.vut.cz/a\tb",
		"https://moodle.vut.cz/a\nb",
		"https://moodle.vut.cz/a\rb",
		"https://moodle.vut.cz/a\u007fb",
		"https://moodle.vut.cz/a\u0085b",
		"https://moodle.vut.cz/a\u200bb",
		"https://moodle.vut.cz/a\u00a0b",
		" https://moodle.vut.cz/a",
		"https://moodle.vut.cz/a ",
		"\thttps://moodle.vut.cz/a",
		"https://moodle.vut.cz/a b",
		"https://moodle.vut.cz/a%20b",
		"",
		" ",
		"   #f",
	]);
	add("relative", [
		"a",
		"./a",
		"../a",
		"../../a",
		"../../../a",
		"/abs/x",
		"/",
		"//other.example/x",
		"//other.example",
		"?q=1",
		"#frag",
		".",
		"..",
		"a/../b",
		"a/./b",
		"a//b",
		"%2e%2e/x",
		"%2E/x",
		"a\\b",
		"\\\\host\\x",
		"/a\\b",
		"a?x=1#y",
		"../section.php?id=9",
		"../mod/page/view.php?id=5",
		"/mod/page/view.php?id=5",
		"view.php?id=3",
		"section.php?id=5#section-5",
		"#section-5",
		"#module-1",
		"?id=5",
	]);
	add("fragment", [
		"https://moodle.vut.cz/course/view.php?id=7#",
		"https://moodle.vut.cz/course/view.php?id=7#frag",
		"https://moodle.vut.cz/course/view.php?id=7#a b",
		"https://moodle.vut.cz/course/view.php?id=7#%41",
		"https://moodle.vut.cz/course/view.php?id=7#ü",
		"https://moodle.vut.cz/course/view.php?id=7#module-12",
		"https://x.example/a#a#b",
		"https://x.example/a#/path?q",
		"https://x.example/#!hash",
		'https://x.example/a#"q"',
		"https://x.example/a#`x`",
		"https://x.example/a#<b>",
		"https://moodle.vut.cz/mod/page/view.php?id=712821#module-712821",
		"https://moodle.vut.cz/mod/page/view.php?id=712821#cm-712821",
		"https://moodle.vut.cz/mod/page/view.php?id=712821#module-999",
		"https://moodle.vut.cz/mod/page/view.php?id=712821#section-712821",
		"https://moodle.vut.cz/mod/page/view.php?id=712821#module-",
		"https://moodle.vut.cz/mod/page/view.php?id=712821#module-12a",
		"https://moodle.vut.cz/course/section.php?id=5",
		"https://moodle.vut.cz/course/section.php?id=5#section-5",
		"https://moodle.vut.cz/course/section.php?id=5#x",
	]);
	add(
		"secret-key",
		["sesskey", "token", "wstoken", "access_token", "client_secret", "client_token", "password", "signature", "sig"].map(
			(k) => `https://moodle.vut.cz/a?${k}=abc`,
		),
	);
	add("secret-key", [
		"https://moodle.vut.cz/a?SESSKEY=abc",
		"https://moodle.vut.cz/a?TOKEN=abc",
		"https://moodle.vut.cz/a?Sig=abc",
		"https://moodle.vut.cz/a?x=1&sesskey=abc",
		"https://moodle.vut.cz/a?sesskey",
		"https://moodle.vut.cz/a?sesskey=",
		"https://moodle.vut.cz/a?se%73skey=1",
		"https://moodle.vut.cz/a?%73ig=1",
		"https://moodle.vut.cz/a?tokens=1",
		"https://moodle.vut.cz/a?mytoken=1",
		"https://moodle.vut.cz/a?x=token",
		"https://moodle.vut.cz/a?x=sesskey&y=2",
		"https://moodle.vut.cz/a?a=1&wstoken=zzz&b=2",
		"https://moodle.vut.cz/a?pass=1",
		"https://moodle.vut.cz/a?sig%3D=1",
		"https://moodle.vut.cz/a?sig+x=1",
		"https://moodle.vut.cz/a#sesskey=1",
		"https://moodle.vut.cz/a?x=1#token=abc",
	]);
	add("pluginfile", [
		"https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf",
		"https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?forcedownload=1",
		"https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?time=123",
		"https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?forcedownload=1&time=5",
		"https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?time=5&forcedownload=1",
		"https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?forcedownload=0&x=1",
		"https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?x=1&forcedownload=1",
		"https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?FORCEDOWNLOAD=1",
		"https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?forcedownload=1&forcedownload=2",
		"https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?forcedownload=1#page=2",
		"https://moodle.vut.cz/webservice/pluginfile.php/1/a.pdf?forcedownload=1",
		"https://moodle.vut.cz/pluginfile.php?forcedownload=1",
		"https://moodle.vut.cz/x/pluginfile.php/y?time=1",
		"https://moodle.vut.cz/pluginfile.phpx/y?time=1",
		"https://moodle.vut.cz/a.pdf?forcedownload=1",
		"https://moodle.vut.cz/draftfile.php/1/a.pdf?forcedownload=1",
		"https://moodle.vut.cz/pluginfile.php/1/a%20b.pdf?forcedownload=1",
		"https://moodle.vut.cz/pluginfile.php/1/č.pdf?time=1&x=a b",
		"https://moodle.vut.cz/pluginfile.php/1/a.pdf?time",
		"https://moodle.vut.cz/pluginfile.php/1/a.pdf?time=",
		"https://moodle.vut.cz/theme/image.php/boost/core/1/f/pdf",
		"https://moodle.vut.cz/theme/image.php/boost/core/1/f/pdf?x=1",
	]);
	add("moodle-ids", [
		"https://moodle.vut.cz/course/view.php?id=7",
		"https://moodle.vut.cz/course/view.php?id=007",
		"https://moodle.vut.cz/course/view.php?id=7&sectionid=3",
		"https://moodle.vut.cz/course/view.php?sectionid=3&id=7",
		"https://moodle.vut.cz/course/view.php?id=7&id=8",
		"https://moodle.vut.cz/course/view.php?id=",
		"https://moodle.vut.cz/course/view.php?id=abc",
		"https://moodle.vut.cz/course/view.php?id=7a",
		"https://moodle.vut.cz/course/view.php?id=-1",
		"https://moodle.vut.cz/course/view.php?id=%37",
		"https://moodle.vut.cz/course/view.php?id=+7",
		"https://moodle.vut.cz/course/view.php?id=7%00",
		"https://moodle.vut.cz/course/view.php?ID=7",
		"https://moodle.vut.cz/course/view.php?name=x",
		"https://moodle.vut.cz/course/view.php/extra?id=7",
		"https://moodle.vut.cz/course/view.php#id=7",
		"https://moodle.vut.cz/course/section.php?id=5&extra=1",
		"https://moodle.vut.cz/course/section.php?extra=1&id=5",
		"https://moodle.vut.cz/course/section.php?id=",
		"https://moodle.vut.cz/mod/page/view.php?id=123&forceview=1",
		"https://moodle.vut.cz/mod/page/view.php?forceview=1&id=123",
		"https://moodle.vut.cz/mod/resource/view.php?id=1&redirect=1",
		"https://moodle.vut.cz/mod/folder/view.php?id=2",
		"https://moodle.vut.cz/mod/assign/view.php?id=3&action=view",
		"https://moodle.vut.cz/mod/forum/view.php?id=4",
		"https://moodle.vut.cz/mod/forum/view.php?id=4&id=5",
		"https://moodle.vut.cz/mod/page/index.php?id=1",
		"https://moodle.vut.cz/mod/view.php?id=1",
		"https://moodle.vut.cz/mod//view.php?id=1",
		"https://moodle.vut.cz/mod/page/view.php?id=0123",
		"https://moodle.vut.cz/mod/page/view.php",
		"https://moodle.vut.cz/MOD/page/view.php?id=1",
		"https://moodle.vut.cz/mod/page/view.php/?id=1",
		"https://moodle.vut.cz/mod/page/view.php?id=1&x=a+b&y=~z",
		"https://external.example/mod/page/view.php?id=1&x=2",
		"https://external.example/course/view.php?id=7&x=2",
	]);
	add("encoding", [
		"https://x.example/a?q=a+b",
		"https://x.example/a?q=a%20b",
		"https://x.example/a?q=a%2Bb",
		"https://x.example/a?q=~x",
		"https://x.example/a?q=%7Ex",
		"https://x.example/a?q=č",
		"https://x.example/a?q=%C4%8D",
		"https://x.example/a?q=%c4%8d",
		"https://x.example/p/č.pdf",
		"https://x.example/p/%C4%8D.pdf",
		"https://x.example/p/%c4%8d.pdf",
		"https://x.example/a b",
		"https://x.example/a?q=a b",
		"https://x.example/a?q=a%2",
		"https://x.example/a?q=%zz",
		"https://x.example/a?q=%",
		"https://x.example/a?a=1&a=2",
		"https://x.example/a?a=&b",
		"https://x.example/a?=x",
		"https://x.example/a?&&a=1&&",
		"https://x.example/a?a=1;b=2",
		"https://x.example/a?q=*",
		"https://x.example/a?q='\"<>",
		"https://x.example/a?q=a=b",
		"https://x.example/a?q=😺",
		"https://x.example/a?q=%F0%9F%98%BA",
		"https://x.example/a?q=\\",
		"https://x.example/a?q=!$()*,-./:;@_",
		"https://x.example/a?q=[]{}|^`",
		"https://x.example/a?q=%25",
		"https://x.example/a?q=%2525",
		"https://x.example/a?q=a%26b&r=c%3Dd",
		"https://x.example/a?q=a%23b",
		"https://x.example/p/a%2Fb",
		"https://x.example/p/a%252Fb",
		"https://x.example/p/a;b",
		"https://x.example/p/a,b",
		"https://x.example/p/(a)",
		"https://x.example/p/[a]",
		"https://x.example/p/{a}",
		"https://x.example/p/a|b",
		"https://x.example/p/a^b",
		"https://x.example/p/a`b",
		'https://x.example/p/a"b',
		"https://x.example/p/a'b",
		"https://x.example/p/a<b>",
		"https://x.example/p/a\\b",
		"https://x.example/p/~user/+plus",
		"https://x.example/p/%7euser",
		"https://x.example/p/é\u0301",
		"https://x.example/p/%e9",
		"https://x.example/p/%E9%FF",
		"https://x.example/a?q=%E9%FF",
		"https://x.example/a?q=a+b+c&r=d+e",
		"https://x.example/a?+=+",
		"https://x.example/a?q=%2b%2B+%20",
		"https://x.example/a?k%20ey=v",
		"https://x.example/a?k+ey=v",
		"https://x.example/a?%C4%8D=1",
		"https://x.example/a?č=1",
		"https://x.example/a?q=A-Z_a.z~0*9",
	]);
	for (const [origin, href] of [
		["http://moodle.vut.cz", "a/b?x=1"],
		["https://moodle.vut.cz:8443", "/a"],
		["https://moodle.vut.cz:8443", "../x"],
		["https://moodle.vut.cz:8443", "?q=1"],
		["http://[::1]:8080", "x"],
		["http://[::1]:8080", "//other.example/x"],
		["http://[::1]:8080", "/pluginfile.php/1/a.pdf?forcedownload=1"],
		["http://127.0.0.1", "/pluginfile.php/1/a.pdf?time=1"],
		["https://moodle.example.org", "pluginfile.php/1/x.pdf?x=1&time=1"],
		["https://moodle.vut.cz", "/mod/page/view.php?id=9&forceview=1#module-9"],
	] as const)
		v.push(["origin-variant", origin, href]);
	return v;
}

function cleanUrlTable(): Json {
	const rows: Json[] = cleanCases().map(([group, origin, href]) => {
		const base = sectionUrl(origin);
		const a = routeA(origin, href);
		const files = (a as { files?: { key: Json }[] }).files;
		const key = files?.[0]?.key;
		const c = typeof key === "string" ? frag(base, href, new Map([[key, "dir/note.md"]])) : null;
		return { group, origin, base, href, route_a_direct_files: a, route_b_fragment: frag(base, href, new Map()), route_c_fragment_localised: c };
	});
	return {
		routes: {
			route_a_direct_files:
				"read_course_html: <a download href> in a section summary; files[0].url = clean_url(base, href), files[0].key = url_key(clean_url)",
			route_b_fragment: "markdown::fragment(<a href>x</a>, base, IAL.md, {}); dropped link text means clean_url returned None",
			route_c_fragment_localised: "same with LinkMap {url_key: dir/note.md}; null when route A produced no file",
		},
		cases: rows,
	};
}

function baseCases(): Json {
	const cases: [string, string][] = [
		["https://moodle.vut.cz/a/b/c.html?x=1#f", "d"],
		["https://moodle.vut.cz/a/b/c.html?x=1#f", "../d"],
		["https://moodle.vut.cz/a/b/c.html?x=1#f", "/d"],
		["https://moodle.vut.cz/a/b/c.html?x=1#f", "?y=2"],
		["https://moodle.vut.cz/a/b/c.html?x=1#f", "#g"],
		["https://moodle.vut.cz/a/b/c.html?x=1#f", ""],
		["https://moodle.vut.cz/a/b/c.html?x=1#f", "//o.example/d"],
		["https://moodle.vut.cz/a/b/", "c"],
		["https://moodle.vut.cz/a/b", "c"],
		["https://moodle.vut.cz", "c"],
		["https://moodle.vut.cz/", "../../c"],
		["http://[::1]:8080/x/y", "z"],
		["https://moodle.vut.cz:8443/p", "q"],
		["not a url", "a"],
		["", "https://moodle.vut.cz/a"],
		["/relative/base", "a"],
		["file:///a/b", "c"],
		["ftp://h/a", "b"],
		["data:text/plain,hi", "x"],
		["mailto:a@b", "c"],
		["https://user:pw@moodle.vut.cz/", "a"],
		["https://moodle.vut.cz/a?sesskey=1", "b"],
		["https://moodle.vut.cz/a?sesskey=1", ""],
		["https://moodle.vut.cz/a?sesskey=1", "#f"],
		["https://moodle.vut.cz/a?x=1", "?"],
		["https://moodle.vut.cz/a?x=1", "#"],
		["https://moodle.vut.cz/a/b", "https://other.example/c"],
		["https://moodle.vut.cz/a/b", "HTTP://OTHER.example:80/c"],
		["https://moodle.vut.cz/čeština/a", "b č"],
		["https://moodle.vut.cz/a b/c", "d"],
		["https://moodle.vut.cz/a;p/b", "c"],
		["https://moodle.vut.cz/course/view.php?id=7", "section.php?id=5"],
		["https://moodle.vut.cz/course/view.php?id=7", "../mod/page/view.php?id=9"],
		["https://moodle.vut.cz/course/view.php?id=7", "#module-9"],
		["http://moodle.vut.cz/a", "https://moodle.vut.cz/a"],
		["https://moodle.vut.cz/a", "//moodle.vut.cz:443/b"],
		["https://moodle.vut.cz/a", "\\\\other.example\\b"],
		["https://moodle.vut.cz/a/b/c", "../../../../d"],
		["https://moodle.vut.cz/a/b/c", "./././d"],
		["https://moodle.vut.cz/a/b/c", ".%2e/d"],
	];
	return {
		note: "markdown::fragment(<a href=H>x</a>, base_url=base, IAL.md, {}) - exercises clean_url with arbitrary bases",
		cases: cases.map(([base, href]) => ({ base, href, fragment: frag(base, href, new Map()) })),
	};
}

const ENDPOINT_INPUTS = [
	"https://moodle.vut.cz/course/view.php?id=7",
	"https://moodle.vut.cz/course/view.php?id=007",
	"https://moodle.vut.cz/course/view.php?id=7&extra=1",
	"https://moodle.vut.cz/course/view.php?extra=1&id=7",
	"https://moodle.vut.cz/course/view.php?id=7&id=8",
	"https://moodle.vut.cz/course/view.php?id=",
	"https://moodle.vut.cz/course/view.php?id=abc",
	"https://moodle.vut.cz/course/view.php?id=7#frag",
	"https://moodle.vut.cz/course/view.php?id=7#",
	"https://moodle.vut.cz/course/view.php?id=%37",
	"https://moodle.vut.cz/course/view.php?id=+7",
	"https://moodle.vut.cz/course/view.php?ID=7",
	"https://moodle.vut.cz/course/view.php",
	"https://moodle.vut.cz/course/view.php?",
	"https://moodle.vut.cz/course/view.php/?id=7",
	"https://moodle.vut.cz/course//view.php?id=7",
	"https://moodle.vut.cz/Course/view.php?id=7",
	"HTTPS://MOODLE.VUT.CZ/course/view.php?id=7",
	"https://moodle.vut.cz:443/course/view.php?id=7",
	"https://moodle.vut.cz:8443/course/view.php?id=7",
	"http://moodle.vut.cz/course/view.php?id=7",
	"http://[::1]:8080/course/view.php?id=7",
	"https://moodle.vut.cz/course/view.php?id=7&sesskey=abc",
	"https://user@moodle.vut.cz/course/view.php?id=7",
	"https://moodle.vut.cz/course/view.php?id=7 ",
	" https://moodle.vut.cz/course/view.php?id=7",
	"https://moodle.vut.cz/course/./view.php?id=7",
	"https://moodle.vut.cz/x/../course/view.php?id=7",
	"https://moodle.vut.cz/course/view.php?id=٧",
	"https://moodle.vut.cz/course/view.php?id=7&x=a+b",
	"https://moodle.vut.cz/course/view.php?id=7&x=~",
	"https://moodle.vut.cz/course/view.php?id=7&x=č",
	"https://moodle.vut.cz/course/view.php?id=12345678901234567890",
	"https://moodle.vut.cz/course/section.php?id=5",
	"https://moodle.vut.cz/course/section.php?id=005",
	"https://moodle.vut.cz/course/section.php?id=5&extra=1",
	"https://moodle.vut.cz/course/section.php?id=5#section-5",
	"https://moodle.vut.cz/course/section.php?id=5&id=6",
	"https://moodle.vut.cz/course/section.php?id=",
	"https://moodle.vut.cz/course/section.php?id=x",
	"https://moodle.vut.cz/course/section.php?id=%35",
	"https://moodle.vut.cz/course/section.php",
	"https://moodle.vut.cz:443/course/section.php?id=5",
	"https://moodle.vut.cz:8443/course/section.php?id=5",
	"http://[::1]:8080/course/section.php?id=5",
	"https://moodle.vut.cz/course/section.php?id=5&token=abc",
	"https://moodle.vut.cz/mod/page/view.php?id=7",
	"https://moodle.vut.cz/mod/page/view.php?id=7&forceview=1",
	"https://moodle.vut.cz/mod/page/view.php?id=7#module-7",
	"https://moodle.vut.cz/mod/page/view.php?id=7&id=8",
	"https://moodle.vut.cz/mod/page/view.php?id=007",
	"https://moodle.vut.cz/mod/page/view.php?id=",
	"https://moodle.vut.cz/mod/page/view.php",
	"https://moodle.vut.cz/mod/resource/view.php?id=7",
	"https://moodle.vut.cz/mod/folder/view.php?id=7",
	"https://moodle.vut.cz/mod/assign/view.php?id=7",
	"https://moodle.vut.cz/mod/forum/view.php?id=7",
	"https://moodle.vut.cz/mod/url/view.php?id=7",
	"https://moodle.vut.cz/mod/page/index.php?id=7",
	"https://moodle.vut.cz:443/mod/page/view.php?id=7",
	"https://moodle.vut.cz:8443/mod/page/view.php?id=7",
	"https://external.example/mod/page/view.php?id=7",
	"https://moodle.vut.cz/mod/page/view.php?id=7&sesskey=abc",
	"https://moodle.vut.cz/MOD/page/view.php?id=7",
];

function endpointCourseView(url: string): Json {
	for (const cand of candidates(url)) if ("ok" in attempt(() => readCourseHtml(coursePage(cand, [["5", ""]]), url, null))) return cand;
	return null;
}
function endpointSection(url: string): Json {
	const origin = originOfUrl(url);
	if (origin === undefined) return { error: "no-origin" };
	const cands = candidates(url);
	const build = (tag: string) => coursePage("7", cands.map((c) => [c, `<p>${tag} ${c}</p>`]));
	const setup = attempt(() => readCourseHtml(build("orig"), `${origin}/course/view.php?id=7`, null));
	if (!("ok" in setup)) return { error: `setup: ${setup.error}` };
	const course = setup.ok;
	const r = attempt(() => applySectionHtml(course, url, build("changed")));
	if (!("ok" in r)) return { error: r.error };
	return { updated_section_ids: course.sections.filter((s) => s.summary_html.includes("changed")).map((s) => lastSegment(s.source.id)) };
}
function endpointModule(url: string): Json {
	const origin = originOfUrl(url);
	if (origin === undefined) return { error: "no-origin" };
	const p = parseUrl(url)?.pathname ?? "";
	const inner = p.startsWith("/mod/") && p.endsWith("/view.php") && p.length >= 14 ? p.slice(5, -9) : undefined;
	const cls = inner !== undefined && inner !== "" && !inner.includes("/") ? `modtype_${inner}` : "modtype_page";
	const cands = candidates(url);
	const passing: Json[] = [];
	let detail: Json = null;
	let lastError: Json = null;
	for (const cand of cands) {
		const page = `<html><body class="course-7"><div class="page-header-headings"><h1>Probe (IAL)</h1></div><div class="course-content"><div data-for="section" data-id="5" data-sectionname="S"><ul><li class="activity ${cls}" data-id="${cand}"><div class="activityname"><a href="${attrEsc(url)}" data-activityname="T">T</a></div></li></ul></div></div></body></html>`;
		const r = attempt(() => readCourseHtml(page, `${origin}/course/view.php?id=7`, null));
		if ("ok" in r) {
			if (detail === null) {
				const a = r.ok.sections[0]?.activities[0] as Activity;
				detail = { kind: a.kind, url: a.source.url, id: a.source.id };
			}
			passing.push(cand);
		} else if (r.error !== "module-id-mismatch") {
			lastError = r.error;
			passing.push(cand);
		}
	}
	const checked = passing.length < cands.length;
	return { checked, passing_ids: checked ? passing : null, first_success: detail, other_error: lastError };
}
function endpointTable(): Json {
	return {
		note: "endpoint_id observed via readers; see src/urls.rs header. course_view = id value accepted for body class course-N (null: foreign-course for all candidates 0-9 and digit runs in the URL).",
		cases: ENDPOINT_INPUTS.map((url) => ({
			url,
			course_view: endpointCourseView(url),
			course_section: endpointSection(url),
			module_view_after_clean_url: endpointModule(url),
		})),
	};
}

const RELATIVE_CASES: [string, string, string | null][] = [
	["IAL.md", "a.pdf", null],
	["IAL.md", "dir/a.pdf", null],
	["dir/index.md", "dir/a.pdf", null],
	["dir/index.md", "a.pdf", null],
	["a/b/c.md", "a/x.md", null],
	["a/b/c.md", "d/e.md", null],
	["a/b/c.md", "a/b/c.md", null],
	["a/b/c.md", "a/b/c/d.md", null],
	["a/b/c/d/e.md", "x/y.md", null],
	["a/index.md", "a/b/index.md", "cm-1"],
	["IAL.md", "IAL.md", "section-5"],
	["Přednášky/Prezentace k přednáškám/index.md", "Přednášky/Prezentace k přednáškám/a (1)#%.pdf", null],
	["IAL.md", "Přednášky/Prezentace k přednáškám/a (1)#%.pdf", null],
	["Přednášky/index.md", "IAL-2.md", "cm-712826"],
	...["a b", "č", "a/b", "#", "", "%41", "a+b", "~x", "a(b)", "a'b", "a*b", "a!b", "a.b-c_d", "😺"].map(
		(f) => ["IAL.md", "a.pdf", f] as [string, string, string],
	),
	...[
		"a b.pdf",
		"a+b.pdf",
		"a~b.pdf",
		"a(1).pdf",
		"a'b.pdf",
		"a*b.pdf",
		"a!b.pdf",
		"a#b.pdf",
		"a%b.pdf",
		"a%41.pdf",
		"čeština.pdf",
		"😺.pdf",
		"a&b.pdf",
		"a=b.pdf",
		"a,b;c.pdf",
		"a[b].pdf",
		"a@b.pdf",
		"a:b.pdf",
		"a$b.pdf",
		"a?b.pdf",
		"a\\b.pdf",
		"A.PDF",
		".hidden",
		"dir/.hidden",
		"a.",
		"a..b",
		"e\u0301.pdf",
		"\u00e9.pdf",
		"a\tb.pdf",
		"a\nb.pdf",
		"a//b",
		"a/",
		"a/./b",
		"a/b/",
	].map((t) => ["IAL.md", t, null] as [string, string, null]),
	["a//b.md", "a/x.md", null],
	["a/", "a/x.md", null],
	["a/b/", "a/x.md", null],
	["a/./b.md", "a/x.md", null],
	["IAL.md", "../escape.pdf", null],
	["../IAL.md", "a.pdf", null],
	["./IAL.md", "a.pdf", null],
	["IAL.md", "./a.pdf", null],
	["a/../IAL.md", "a.pdf", null],
	["IAL.md", "a/../b.pdf", null],
	["/IAL.md", "a.pdf", null],
	["IAL.md", "/a.pdf", null],
	["", "a.pdf", null],
	["IAL.md", "", null],
	[".", "a.pdf", null],
	["IAL.md", "..", null],
	["IAL.md", ".", null],
	["//IAL.md", "a.pdf", null],
	["C:\\x\\IAL.md", "a.pdf", null],
	["IAL.md", "C:\\x\\a.pdf", null],
];

function urlGoldens(out: Out): void {
	putJson(out, "urls/clean_url.json", cleanUrlTable());
	putJson(out, "urls/clean_url_bases.json", baseCases());
	putJson(out, "urls/endpoint_id.json", endpointTable());
	putJson(out, "urls/relative_link.json", {
		cases: RELATIVE_CASES.map(([note, target, f]) => ({ note, target, fragment: f, result: res(() => relativeLink(note, target, f), (s) => s) })),
	});
}
