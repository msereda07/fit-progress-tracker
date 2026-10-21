// Port of `src/import/refresh.rs`: the semantic study-source observer (fail-closed), validation,
// comparisons, the legacy Markdown projection and the `study-source-v1` sidecar codec. Sidecar bytes
// match `toml_edit =0.25.15` output; decoding uses the core `TomlDocument` to tell `[[tables]]` from
// inline arrays as `toml_edit` does.

import { TomlDocument, type Table, type TomlValue } from "../toml/document";
import { attr, classes, type DNode, descendants, parseHtmlFragment, rawText } from "./dom";
import type { Activity, ActivityKind, Course } from "./model";
import {
	byteCompare,
	byteLen,
	endsWithWhitespace,
	fromUtf8,
	hasControl,
	isAsciiDigits,
	lines,
	parseU32,
	parseUsize,
	rsplitOnce,
	sortedKeys,
	splitOnce,
	splitWhitespace,
	startsWithWhitespace,
	trim,
	trimEndMatches,
	trimStart,
	utf8,
} from "../shared/text";
import { cleanUrl, fragmentOf, hrefOf, originOf, parseUrl, queryPairs, sameOrigin, setPairs } from "../shared/url";

export const INPUT_LIMIT = 10 * 1024 * 1024;
export const SIDECAR_LIMIT = 32 * 1024 * 1024;
const STRING_LIMIT = 1024 * 1024;
const BLOCK_LIMIT = 10000;
const TOKEN_LIMIT = 100000;
const DEPTH_LIMIT = 128;
const URL_LIMIT = 16384;
const ID_LIMIT = 4096;
const LANGUAGE_LIMIT = 128;
export const FORMAT = "study-source-v1";

export type SemanticKind = "root" | "activity" | "binary";
export type UnknownReason =
	| "MissingHistory"
	| "CorruptHistory"
	| "UnsupportedFormat"
	| "ForeignEvidence"
	| "AmbiguousAuthorship"
	| "LostAttributes"
	| "UnsupportedSyntax"
	| "IncompleteContent"
	| "ResourceLimit";

export const REASON_CODES: Readonly<Record<UnknownReason, string>> = {
	MissingHistory: "missing-history",
	CorruptHistory: "corrupt-history",
	UnsupportedFormat: "unsupported-format",
	ForeignEvidence: "foreign-evidence",
	AmbiguousAuthorship: "legacy-ambiguous-authorship",
	LostAttributes: "legacy-lost-attributes",
	UnsupportedSyntax: "unsupported-syntax",
	IncompleteContent: "incomplete-content",
	ResourceLimit: "resource-limit",
};

/** `"course"`, `"section"` or `"activity:<kind>"`. */
export type SourceKind = "course" | "section" | `activity:${ActivityKind}`;
export type Surface = "section-summary" | "activity-inline" | "activity-detail";
const SUFFIX: Readonly<Record<Surface, string>> = { "section-summary": "summary", "activity-inline": "inline", "activity-detail": "detail" };

export type StudyTag =
	| {
			tag:
				| "paragraph"
				| "quote"
				| "unordered-list"
				| "list-item"
				| "definition-list"
				| "definition-term"
				| "definition-description"
				| "table"
				| "row"
				| "break"
				| "rule"
				| "deleted";
	  }
	| { tag: "heading"; level: number }
	| { tag: "ordered-list"; start: number }
	| { tag: "cell" | "header-cell"; rowspan: number; colspan: number };

export type LinkTarget =
	| { kind: "web"; url_without_fragment: string; fragment: string | null }
	| { kind: "moodle"; owner_id: string; endpoint: string; fragment: string | null };

export type StudyToken =
	| { type: "start"; tag: StudyTag }
	| { type: "end"; tag: StudyTag }
	| { type: "text"; text: string }
	| { type: "code"; block: boolean; language: string | null; text: string }
	| { type: "anchor"; id: string }
	| { type: "link-start"; target: LinkTarget }
	| { type: "link-end" }
	| { type: "image"; target: LinkTarget; alt: string };

export interface StudyBlock {
	source_id: string;
	source_kind: SourceKind;
	surface: Surface;
	generated_target: LinkTarget | null;
	payload: StudyToken[];
}
export interface OrganisationBlock {
	source_id: string;
	title: string;
	section_id: string | null;
	position: number;
}
export interface StudyObservation {
	owner_source_id: string;
	kind: SemanticKind;
	/** Keyed `{source_id}:{summary|inline|detail}`; iterate with `sortedKeys`. */
	blocks: Map<string, StudyBlock>;
	organisation: OrganisationBlock[];
}
export type Projection = { known: StudyObservation } | { unknown: UnknownReason };
export type ContentComparison = { verdict: "Same" } | { verdict: "Changed" } | { verdict: "Unknown"; reason: UnknownReason };
export type NoteInput = { root: Course } | { activity: Activity };
export interface LegacyEvidence {
	retained: Map<string, StudyToken[]>;
	complete: StudyObservation | null;
	gaps: UnknownReason[];
}
export interface HistoricalProof {
	readonly bytes: Uint8Array;
	readonly observation: StudyObservation;
}
/** `refresh::bound_history` (crate-internal in Rust). */
export function boundHistory(bytes: Uint8Array, observation: StudyObservation): HistoricalProof {
	return { bytes, observation };
}

export class RefreshFailure extends Error {
	constructor(readonly reason: UnknownReason) {
		super(reason);
	}
}
function fail(reason: UnknownReason): never {
	throw new RefreshFailure(reason);
}
/** Runs `f`, mapping a refresh failure to its reason; other errors propagate. */
export function tryReason<T>(f: () => T): { ok: T } | { err: UnknownReason } {
	try {
		return { ok: f() };
	} catch (e) {
		if (e instanceof RefreshFailure) return { err: e.reason };
		throw e;
	}
}

function limit(n: number, max: number): void {
	if (n > max) fail("ResourceLimit");
}
function inert(s: string, max: number): void {
	limit(byteLen(s), max);
	if (hasControl(s)) fail("UnsupportedSyntax");
}
function emit(out: StudyToken[], t: StudyToken): void {
	limit(out.length + 1, TOKEN_LIMIT);
	out.push(t);
}
function ordinary(out: StudyToken[], s: string): void {
	limit(byteLen(s), STRING_LIMIT);
	let normalized = splitWhitespace(s).join(" ");
	if (startsWithWhitespace(s)) normalized = ` ${normalized}`;
	if (endsWithWhitespace(s)) normalized += " ";
	const last = out[out.length - 1];
	if (last?.type === "text") {
		limit(byteLen(last.text) + byteLen(normalized), STRING_LIMIT);
		last.text += normalized;
	} else if (normalized !== "") emit(out, { type: "text", text: normalized });
}

// ---------- equality ----------

function tagEq(a: StudyTag, b: StudyTag): boolean {
	if (a.tag !== b.tag) return false;
	if (a.tag === "heading") return a.level === (b as typeof a).level;
	if (a.tag === "ordered-list") return a.start === (b as typeof a).start;
	if (a.tag === "cell" || a.tag === "header-cell") {
		const c = b as typeof a;
		return a.rowspan === c.rowspan && a.colspan === c.colspan;
	}
	return true;
}
export function targetEq(a: LinkTarget | null, b: LinkTarget | null): boolean {
	if (a === null || b === null) return a === b;
	if (a.kind === "web" && b.kind === "web") return a.url_without_fragment === b.url_without_fragment && a.fragment === b.fragment;
	if (a.kind === "moodle" && b.kind === "moodle") return a.owner_id === b.owner_id && a.endpoint === b.endpoint && a.fragment === b.fragment;
	return false;
}
export function tokenEq(a: StudyToken, b: StudyToken): boolean {
	switch (a.type) {
		case "start":
		case "end":
			return a.type === b.type && tagEq(a.tag, (b as typeof a).tag);
		case "text":
			return b.type === "text" && a.text === b.text;
		case "code":
			return b.type === "code" && a.block === b.block && a.language === b.language && a.text === b.text;
		case "anchor":
			return b.type === "anchor" && a.id === b.id;
		case "link-start":
			return b.type === "link-start" && targetEq(a.target, b.target);
		case "link-end":
			return b.type === "link-end";
		case "image":
			return b.type === "image" && a.alt === b.alt && targetEq(a.target, b.target);
	}
}
function tokensEq(a: readonly StudyToken[], b: readonly StudyToken[]): boolean {
	return a.length === b.length && a.every((t, i) => tokenEq(t, b[i] as StudyToken));
}
function blockEq(a: StudyBlock, b: StudyBlock): boolean {
	return (
		a.source_id === b.source_id &&
		a.source_kind === b.source_kind &&
		a.surface === b.surface &&
		targetEq(a.generated_target, b.generated_target) &&
		tokensEq(a.payload, b.payload)
	);
}
/** `StudyObservation: PartialEq`. */
export function observationEq(a: StudyObservation, b: StudyObservation): boolean {
	if (a.owner_source_id !== b.owner_source_id || a.kind !== b.kind || a.blocks.size !== b.blocks.size) return false;
	for (const [k, v] of a.blocks) {
		const w = b.blocks.get(k);
		if (w === undefined || !blockEq(v, w)) return false;
	}
	return (
		a.organisation.length === b.organisation.length &&
		a.organisation.every((r, i) => {
			const s = b.organisation[i] as OrganisationBlock;
			return r.source_id === s.source_id && r.title === s.title && r.section_id === s.section_id && r.position === s.position;
		})
	);
}

// ---------- observation ----------

const ENDPOINTS: Partial<Record<ActivityKind, string>> = {
	page: "/mod/page/view.php",
	assignment: "/mod/assign/view.php",
	folder: "/mod/folder/view.php",
	resource: "/mod/resource/view.php",
};

/** `refresh::target`: a link destination, qualified as a Moodle self-link when it is the owner's endpoint. */
export function target(base: string, href: string, owner: string, kind: ActivityKind): LinkTarget {
	inert(href, URL_LIMIT);
	const b = parseUrl(base) ?? fail("ForeignEvidence");
	const safe = cleanUrl(hrefOf(b), href) ?? fail("UnsupportedSyntax");
	limit(byteLen(safe), URL_LIMIT);
	const url = parseUrl(safe) ?? fail("UnsupportedSyntax");
	const fragment = fragmentOf(url);
	if (fragment !== null) inert(fragment, ID_LIMIT);
	url.hash = "";
	const endpoint = ENDPOINTS[kind] ?? "";
	const ids = queryPairs(url)
		.filter(([k]) => k === "id")
		.map(([, v]) => v);
	const course = owner.split(":course:")[1]?.split(":")[0] ?? "";
	const id = ids[0];
	const qualified =
		sameOrigin(url, b) &&
		endpoint !== "" &&
		url.pathname === endpoint &&
		ids.length === 1 &&
		id !== undefined &&
		isAsciiDigits(id) &&
		owner === `moodle:${originOf(url) ?? "null"}:course:${course}:cm:${id}`;
	if (qualified) {
		setPairs(
			url,
			queryPairs(url).filter(([k]) => k !== "forceview"),
		);
		return { kind: "moodle", owner_id: owner, endpoint: hrefOf(url), fragment };
	}
	return { kind: "web", url_without_fragment: hrefOf(url), fragment };
}

function validateTarget(t: LinkTarget): void {
	const url = t.kind === "web" ? t.url_without_fragment : t.endpoint;
	inert(url, URL_LIMIT);
	if (t.fragment !== null) inert(t.fragment, ID_LIMIT);
	const u = parseUrl(url) ?? fail("CorruptHistory");
	if (fragmentOf(u) !== null) fail("CorruptHistory");
	target(url, url, "", "label");
	if (t.kind === "moodle") {
		inert(t.owner_id, ID_LIMIT);
		const kind = (Object.keys(ENDPOINTS) as ActivityKind[]).find((k) => ENDPOINTS[k] === u.pathname) ?? fail("ForeignEvidence");
		const independently = target(url, url, t.owner_id, kind);
		if (independently.kind === "moodle") independently.fragment = t.fragment;
		if (!targetEq(independently, t)) fail("ForeignEvidence");
	}
}

function targetBytes(t: LinkTarget): number {
	const f = t.fragment === null ? 0 : byteLen(t.fragment);
	return t.kind === "web" ? byteLen(t.url_without_fragment) + f : byteLen(t.owner_id) + byteLen(t.endpoint) + f;
}

function language(el: DNode): string | null {
	const declarations = new Set<string>();
	const sources = [el, ...el.children.filter((c) => c.kind === "element" && c.name === "code")];
	for (const e of sources) {
		const values: string[] = [];
		const lang = attr(e, "lang");
		if (lang !== undefined) values.push(lang);
		for (const c of classes(e)) if (c.startsWith("language-")) values.push(c.slice("language-".length));
		for (const s of values) {
			inert(s, LANGUAGE_LIMIT);
			if (s === "") fail("UnsupportedSyntax");
			declarations.add(s);
		}
	}
	if (declarations.size > 1) fail("UnsupportedSyntax");
	return [...declarations][0] ?? null;
}

function numbered(el: DNode): number | undefined {
	if (el.name !== "div") return undefined;
	const first = el.children.find((n) => !(n.kind === "text" && trim(n.data) === ""));
	if (first === undefined || first.kind !== "text") return undefined;
	const split = splitOnce(trimStart(first.data), ".");
	if (split === undefined) return undefined;
	const [s] = split;
	if (s === "" || !isAsciiDigits(s)) return undefined;
	return parseU32(s);
}

const isTag = (t: StudyToken | undefined) => t !== undefined && (t.type === "start" || t.type === "end");

function walk(el: DNode, base: string, owner: string, kind: ActivityKind, out: StudyToken[], depth: number): void {
	limit(depth, DEPTH_LIMIT);
	let list: [number, number] | null = null;
	for (const node of el.children) {
		if (node.kind === "element") {
			const n = numbered(node);
			if (n !== undefined) {
				if (list === null || list[1] !== n) {
					if (list !== null) emit(out, { type: "end", tag: { tag: "ordered-list", start: list[0] } });
					emit(out, { type: "start", tag: { tag: "ordered-list", start: n } });
					list = [n, n];
				}
				emit(out, { type: "start", tag: { tag: "list-item" } });
				const body: StudyToken[] = [];
				walk(node, base, owner, kind, body, depth + 1);
				const first = body[0];
				if (first?.type === "text") {
					const t = trimStart(first.text);
					const prefix = `${n}.`;
					first.text = trimStart(t.startsWith(prefix) ? t.slice(prefix.length) : t);
				}
				for (const t of body) emit(out, t);
				emit(out, { type: "end", tag: { tag: "list-item" } });
				if (n + 1 > 0xffffffff) fail("UnsupportedSyntax");
				list = [list[0], n + 1];
				continue;
			}
			if (list !== null) {
				emit(out, { type: "end", tag: { tag: "ordered-list", start: list[0] } });
				list = null;
			}
			visit(node, base, owner, kind, out, depth + 1);
		} else if (node.kind === "text") {
			if (list !== null && trim(node.data) === "") continue;
			if (list !== null) {
				emit(out, { type: "end", tag: { tag: "ordered-list", start: list[0] } });
				list = null;
			}
			ordinary(out, node.data);
		}
	}
	if (list !== null) emit(out, { type: "end", tag: { tag: "ordered-list", start: list[0] } });
}

const DROPPED = new Set(["script", "style", "nav", "form", "button", "input", "select", "textarea", "svg", "noscript"]);
const CHROME = new Set(["sr-only", "accesshide", "activityicon", "icon"]);
const ALLOWED_ATTRS = new Set(["id", "name", "class", "style", "href", "src", "alt", "title", "lang", "start", "rowspan", "colspan", "role"]);
const CODE_CHILDREN = new Set(["code", "tt", "span", "em", "strong", "b", "i"]);
const SIMPLE_TAGS: Readonly<Record<string, StudyTag["tag"]>> = {
	p: "paragraph",
	blockquote: "quote",
	ul: "unordered-list",
	li: "list-item",
	dl: "definition-list",
	dt: "definition-term",
	dd: "definition-description",
	table: "table",
	tr: "row",
	br: "break",
	hr: "rule",
	del: "deleted",
};
const TRANSPARENT = new Set(["html", "div", "span", "em", "strong", "b", "i", "a", "thead", "tbody"]);

function visit(el: DNode, base: string, owner: string, kind: ActivityKind, out: StudyToken[], depth: number): void {
	limit(depth, DEPTH_LIMIT);
	const name = el.name;
	if (DROPPED.has(name) || classes(el).some((c) => CHROME.has(c))) return;
	if (name === "img" && attr(el, "src")?.includes("theme/image.php")) return;
	for (const a of el.attrs) {
		if (
			(name === "a" && (a.name === "target" || a.name === "rel")) ||
			(a.name === "dir" && a.value === "ltr") ||
			(name === "table" && a.name === "border") ||
			((name === "th" || name === "td") && a.name === "align")
		)
			continue;
		if (!ALLOWED_ATTRS.has(a.name)) fail("UnsupportedSyntax");
	}
	const href = attr(el, "href");
	if (name === "a" && href !== undefined && cleanUrl(base, href) === undefined) return;
	const id = attr(el, "id") ?? (name === "a" ? attr(el, "name") : undefined);
	if (id !== undefined) {
		inert(id, ID_LIMIT);
		if (id === "") fail("UnsupportedSyntax");
		emit(out, { type: "anchor", id });
	}
	if (name === "pre" || name === "code" || name === "tt") {
		const lang = language(el);
		for (const child of descendants(el)) {
			if (child.kind !== "element") continue;
			if (
				!CODE_CHILDREN.has(child.name) ||
				child.attrs.some((a) => a.name !== "class" && a.name !== "style" && a.name !== "lang") ||
				(child.name !== "code" && (attr(child, "lang") !== undefined || classes(child).some((c) => c.startsWith("language-"))))
			)
				fail("UnsupportedSyntax");
		}
		let text = "";
		let bytes = 0;
		for (const d of descendants(el)) {
			if (d.kind !== "text") continue;
			bytes += byteLen(d.data);
			limit(bytes, STRING_LIMIT);
			text += d.data;
		}
		emit(out, { type: "code", block: name === "pre", language: lang, text });
		return;
	}
	if (name === "iframe") {
		const src = attr(el, "src") ?? fail("UnsupportedSyntax");
		const u = parseUrl(src) ?? fail("UnsupportedSyntax");
		if (u.hostname !== "www.youtube.com" || u.pathname !== "/embed/videoseries") fail("UnsupportedSyntax");
		const lists = queryPairs(u).filter(([k]) => k === "list");
		if (lists.length !== 1) fail("UnsupportedSyntax");
		const url = new URL("https://www.youtube.com/playlist");
		setPairs(url, [["list", (lists[0] as [string, string])[1]]]);
		emit(out, { type: "link-start", target: target(base, url.href, owner, kind) });
		ordinary(out, attr(el, "title") ?? "YouTube playlist");
		emit(out, { type: "link-end" });
		return;
	}
	if (name === "img") {
		const src = attr(el, "src") ?? fail("UnsupportedSyntax");
		if (src.includes("theme/image.php")) return;
		const alt = attr(el, "alt") ?? "";
		limit(byteLen(alt), STRING_LIMIT);
		emit(out, { type: "image", target: target(base, src, owner, kind), alt });
		return;
	}
	if (name === "a" && href !== undefined) {
		emit(out, { type: "link-start", target: target(base, href, owner, kind) });
		walk(el, base, owner, kind, out, depth);
		emit(out, { type: "link-end" });
		return;
	}
	const number = (a: string): number => {
		const n = parseU32(attr(el, a) ?? "1") ?? fail("UnsupportedSyntax");
		if (n === 0) fail("UnsupportedSyntax");
		return n;
	};
	let tag: StudyTag | null;
	const simple = SIMPLE_TAGS[name];
	if (simple !== undefined) tag = { tag: simple } as StudyTag;
	else if (/^h[1-6]$/.test(name)) tag = { tag: "heading", level: Number(name.charAt(1)) };
	else if (name === "ol") tag = { tag: "ordered-list", start: number("start") };
	else if (name === "td" || name === "th") {
		const rowspan = number("rowspan");
		const colspan = number("colspan");
		tag = { tag: name === "td" ? "cell" : "header-cell", rowspan, colspan };
	} else if (TRANSPARENT.has(name)) tag = null;
	else fail("UnsupportedSyntax");
	if (tag !== null) emit(out, { type: "start", tag });
	walk(el, base, owner, kind, out, depth);
	if (tag !== null) emit(out, { type: "end", tag });
}

function payload(html: string, base: string, owner: string, kind: ActivityKind): StudyToken[] {
	limit(byteLen(html), INPUT_LIMIT);
	if (html.includes("\0")) fail("UnsupportedSyntax");
	const dom = parseHtmlFragment(html);
	if (dom.errors > 0) fail("UnsupportedSyntax");
	const depthOf = (n: DNode) => {
		let count = 0;
		for (let p = n.parent; p !== null; p = p.parent) count++;
		return Math.max(0, count - 2);
	};
	limit(depthOf(dom.root), DEPTH_LIMIT);
	for (const n of descendants(dom.root)) limit(depthOf(n), DEPTH_LIMIT);
	const tokens: StudyToken[] = [];
	walk(dom.root, base, owner, kind, tokens, 0);
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i] as StudyToken;
		if (t.type !== "text") continue;
		const left = i === 0 || isTag(tokens[i - 1]);
		const right = i + 1 === tokens.length || isTag(tokens[i + 1]);
		const leading = !left && t.text.startsWith(" ");
		const trailing = !right && t.text.endsWith(" ");
		let s = splitWhitespace(t.text).join(" ");
		if (leading) s = ` ${s}`;
		if (trailing) s += " ";
		t.text = s;
	}
	return tokens.filter((t) => !(t.type === "text" && t.text === ""));
}

/** `refresh::observe_note`. */
export function observeNote(input: NoteInput, authority: boolean): Projection {
	if (!authority) return { unknown: "IncompleteContent" };
	const r = tryReason(() => collect(input));
	return "ok" in r ? { known: r.ok } : { unknown: r.err };
}

function collect(input: NoteInput): StudyObservation {
	const [owner, kind]: [string, SemanticKind] = "root" in input ? [input.root.source.id, "root"] : [input.activity.source.id, "activity"];
	inert(owner, ID_LIMIT);
	let total = 0;
	let count = 0;
	const budget = (s: string) => {
		limit(byteLen(s), INPUT_LIMIT);
		total += byteLen(s);
		limit(total, INPUT_LIMIT);
		count += 1;
		limit(count, BLOCK_LIMIT);
	};
	if ("root" in input) {
		for (const s of input.root.sections) {
			budget(s.summary_html);
			for (const a of s.activities) budget(a.inline_html);
		}
	} else budget(input.activity.detail_html ?? fail("IncompleteContent"));
	const o: StudyObservation = { owner_source_id: owner, kind, blocks: new Map(), organisation: [] };
	const add = (id: string, sourceKind: SourceKind, surface: Surface, html: string, base: string, ak: ActivityKind, generated: boolean) => {
		inert(id, ID_LIMIT);
		limit(o.blocks.size + 1, BLOCK_LIMIT);
		const generatedTarget = generated ? target(base, base, id, ak) : null;
		const block: StudyBlock = { source_id: id, source_kind: sourceKind, surface, generated_target: generatedTarget, payload: payload(html, base, id, ak) };
		const key = `${id}:${SUFFIX[surface]}`;
		if (o.blocks.has(key)) fail("CorruptHistory");
		o.blocks.set(key, block);
	};
	if ("root" in input) {
		const c = input.root;
		o.organisation.push({ source_id: owner, title: c.title, section_id: null, position: 0 });
		c.sections.forEach((s, i) => {
			add(s.source.id, "section", "section-summary", s.summary_html, s.source.url, "label", false);
			o.organisation.push({ source_id: s.source.id, title: s.title, section_id: null, position: i });
			s.activities.forEach((a, j) => {
				add(a.source.id, `activity:${a.kind}`, "activity-inline", a.inline_html, a.source.url, a.kind, a.kind !== "label");
				o.organisation.push({ source_id: a.source.id, title: a.title, section_id: s.source.id, position: j });
			});
		});
	} else {
		const a = input.activity;
		add(a.source.id, `activity:${a.kind}`, "activity-detail", a.detail_html ?? fail("IncompleteContent"), a.source.url, a.kind, false);
		o.organisation.push({ source_id: owner, title: a.title, section_id: null, position: 0 });
	}
	validateOrThrow(o);
	return o;
}

function validateTag(t: StudyTag): void {
	if (t.tag === "heading" && !(t.level >= 1 && t.level <= 6)) fail("CorruptHistory");
	if ((t.tag === "cell" || t.tag === "header-cell") && (t.rowspan === 0 || t.colspan === 0)) fail("CorruptHistory");
}

function validateOrThrow(o: StudyObservation): void {
	inert(o.owner_source_id, ID_LIMIT);
	limit(o.blocks.size, BLOCK_LIMIT);
	let count = o.organisation.length;
	limit(count, TOKEN_LIMIT);
	let bytes = byteLen(o.owner_source_id);
	const addBytes = (n: number) => {
		bytes += n;
		limit(bytes, SIDECAR_LIMIT);
	};
	const prefix = `${o.owner_source_id}:`;
	const orgIds = new Set<string>();
	for (const r of o.organisation) {
		inert(r.source_id, ID_LIMIT);
		limit(byteLen(r.title), STRING_LIMIT);
		addBytes(byteLen(r.source_id));
		addBytes(byteLen(r.title));
		if (r.source_id !== o.owner_source_id && !r.source_id.startsWith(prefix)) fail("ForeignEvidence");
		if (orgIds.has(r.source_id)) fail("CorruptHistory");
		orgIds.add(r.source_id);
		if (r.section_id !== null) {
			inert(r.section_id, ID_LIMIT);
			addBytes(byteLen(r.section_id));
		}
	}
	for (const key of sortedKeys(o.blocks)) {
		const b = o.blocks.get(key) as StudyBlock;
		inert(b.source_id, ID_LIMIT);
		addBytes(byteLen(key));
		addBytes(byteLen(b.source_id));
		if (key !== `${b.source_id}:${SUFFIX[b.surface]}` || (b.source_id !== o.owner_source_id && !b.source_id.startsWith(prefix))) fail("ForeignEvidence");
		const activity = b.source_kind.startsWith("activity:");
		const fits =
			(o.kind === "root" && b.surface === "section-summary" && b.source_kind === "section") ||
			(o.kind === "root" && b.surface === "activity-inline" && activity) ||
			(o.kind === "activity" && b.surface === "activity-detail" && activity);
		if (!fits) fail("ForeignEvidence");
		count += b.payload.length;
		limit(count, TOKEN_LIMIT);
		const stack: (StudyTag | null)[] = [];
		for (const t of b.payload) {
			switch (t.type) {
				case "start":
					validateTag(t.tag);
					stack.push(t.tag);
					limit(stack.length, DEPTH_LIMIT);
					break;
				case "end": {
					if (stack.length === 0) fail("CorruptHistory");
					const top = stack.pop();
					if (top === null || top === undefined || !tagEq(top, t.tag)) fail("CorruptHistory");
					break;
				}
				case "link-start":
					validateTarget(t.target);
					addBytes(targetBytes(t.target));
					stack.push(null);
					limit(stack.length, DEPTH_LIMIT);
					break;
				case "link-end": {
					if (stack.length === 0 || stack.pop() !== null) fail("CorruptHistory");
					break;
				}
				case "text":
					limit(byteLen(t.text), STRING_LIMIT);
					addBytes(byteLen(t.text));
					if (t.text.includes("\0")) fail("CorruptHistory");
					break;
				case "code":
					limit(byteLen(t.text), STRING_LIMIT);
					addBytes(byteLen(t.text));
					if (t.language !== null) {
						inert(t.language, LANGUAGE_LIMIT);
						addBytes(byteLen(t.language));
						if (t.language === "") fail("CorruptHistory");
					}
					break;
				case "anchor":
					inert(t.id, ID_LIMIT);
					addBytes(byteLen(t.id));
					if (t.id === "") fail("CorruptHistory");
					break;
				case "image":
					validateTarget(t.target);
					limit(byteLen(t.alt), STRING_LIMIT);
					addBytes(targetBytes(t.target));
					addBytes(byteLen(t.alt));
					break;
			}
		}
		if (stack.length > 0) fail("CorruptHistory");
		if (b.generated_target !== null) {
			validateTarget(b.generated_target);
			addBytes(targetBytes(b.generated_target));
		}
	}
}

/** `refresh::validate`: `null` when valid. */
export function validate(o: StudyObservation): UnknownReason | null {
	const r = tryReason(() => validateOrThrow(o));
	return "err" in r ? r.err : null;
}

function verdict(r: { ok: boolean } | { err: UnknownReason }): ContentComparison {
	if ("err" in r) return { verdict: "Unknown", reason: r.err };
	return r.ok ? { verdict: "Same" } : { verdict: "Changed" };
}

export function compareKnown(old: StudyObservation, now: StudyObservation): ContentComparison {
	return verdict(
		tryReason(() => {
			validateOrThrow(old);
			validateOrThrow(now);
			if (old.owner_source_id !== now.owner_source_id || old.kind !== now.kind) fail("ForeignEvidence");
			if (old.blocks.size !== now.blocks.size) return false;
			for (const [key, b] of old.blocks) {
				const n = now.blocks.get(key);
				if (n === undefined || b.surface !== n.surface || !targetEq(b.generated_target, n.generated_target) || !tokensEq(b.payload, n.payload)) return false;
			}
			return true;
		}),
	);
}

// ---------- legacy projection ----------

function anchor(line: string, prefix: string): string | undefined {
	const open = '<a id="';
	const close = '"></a>';
	if (!line.startsWith(open)) return undefined;
	const rest = line.slice(open.length);
	if (!rest.endsWith(close)) return undefined;
	const inner = rest.slice(0, rest.length - close.length);
	if (!inner.startsWith(prefix)) return undefined;
	const n = inner.slice(prefix.length);
	return n !== "" && isAsciiDigits(n) ? n : undefined;
}

function plain(s: string): boolean {
	return s !== "" && !/[[\]`*_<>\\|]/.test(s) && !/^[#\-+]/.test(s);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** `refresh::project_legacy`: what a pre-sidecar note still proves about its source. */
export function projectLegacy(bytes: Uint8Array, kind: SemanticKind, owner: string, historical: HistoricalProof | null): LegacyEvidence {
	limit(bytes.length, historical !== null ? SIDECAR_LIMIT : INPUT_LIMIT);
	inert(owner, ID_LIMIT);
	if (historical !== null) {
		const o = historical.observation;
		if (!bytesEqual(historical.bytes, bytes) || o.owner_source_id !== owner || o.kind !== kind) fail("ForeignEvidence");
		return { retained: new Map(), complete: structuredClone(o), gaps: [] };
	}
	if (bytes.length === 0) fail("MissingHistory");
	const md = fromUtf8(bytes) ?? fail("CorruptHistory");
	if (md.includes("\0")) fail("CorruptHistory");
	const retained = new Map<string, StudyToken[]>();
	let reason: UnknownReason = "LostAttributes";
	const insert = (key: string, token: StudyToken, max: number) => {
		limit(retained.size + 1, max);
		retained.set(key, [token]);
	};
	if (kind === "binary") fail("UnsupportedSyntax");
	const all = lines(md);
	if (kind === "activity") {
		const cm = anchor(all[0] ?? fail("MissingHistory"), "cm-") ?? fail("UnsupportedSyntax");
		if (!owner.endsWith(`:cm:${cm}`)) fail("ForeignEvidence");
		if (all[1] !== "" || !(all[2] ?? "\u0000").startsWith("# ") || all[2] === undefined) fail("UnsupportedSyntax");
		const body = all.slice(3).join("\n");
		let p = 0;
		let code = 0;
		for (const part of body.split("\n\n")) {
			const s = trim(part);
			if (s === "") continue;
			limit(byteLen(s), STRING_LIMIT);
			const fenced = s.startsWith("```\n") && s.slice(4).endsWith("\n```") ? s.slice(4, s.length - 4) : undefined;
			if (fenced !== undefined) {
				insert(`${owner}:detail/code:${code}`, { type: "code", block: true, language: null, text: fenced }, TOKEN_LIMIT);
				code += 1;
			} else if (s.startsWith("#") && lines(s).length === 1) {
				// Historical heading IDs are absent, not known absent.
			} else if (plain(s)) {
				insert(`${owner}:detail/p:${p}`, { type: "text", text: splitWhitespace(s).join(" ") }, TOKEN_LIMIT);
				p += 1;
			} else fail("UnsupportedSyntax");
		}
	} else {
		if (!(all[0] ?? "").startsWith("# ") || all[0] === undefined) fail("UnsupportedSyntax");
		const seen = new Set<string>();
		let section = false;
		let bodyKey: string | null = null;
		let paragraph = 0;
		let i = 1;
		const next = () => (i < all.length ? all[i++] : undefined);
		for (let line = next(); line !== undefined; line = next()) {
			if (line === "") continue;
			const sid = anchor(line, "section-");
			const cid = sid === undefined ? anchor(line, "cm-") : undefined;
			if (sid !== undefined) {
				if (seen.has(`section:${sid}`)) fail("CorruptHistory");
				seen.add(`section:${sid}`);
				if (next() !== "") fail("UnsupportedSyntax");
				if (!(next() ?? "\u0000").startsWith("## ")) fail("UnsupportedSyntax");
				section = true;
				bodyKey = `${owner}:section:${sid}:summary`;
				paragraph = 0;
			} else if (cid !== undefined) {
				if (!section || seen.has(`cm:${cid}`)) fail("CorruptHistory");
				seen.add(`cm:${cid}`);
				if (next() !== "") fail("UnsupportedSyntax");
				const heading = next();
				const after = heading?.startsWith("### [") ? heading.slice(5) : undefined;
				const split = after === undefined ? undefined : rsplitOnce(after, "](");
				if (split === undefined) fail("UnsupportedSyntax");
				const href = split[1].endsWith(")") ? split[1].slice(0, -1) : fail("UnsupportedSyntax");
				const u = parseUrl(href) ?? fail("UnsupportedSyntax");
				if (u.hostname === "moodle.vut.cz") fail("UnsupportedSyntax");
				insert(`${owner}:cm:${cid}:inline/target`, { type: "link-start", target: target(href, href, "", "label") }, BLOCK_LIMIT);
				reason = "AmbiguousAuthorship";
				bodyKey = `${owner}:cm:${cid}:inline`;
				paragraph = 0;
			} else if (plain(line)) {
				const key = bodyKey ?? fail("UnsupportedSyntax");
				let text = line;
				while (i < all.length && (all[i] as string) !== "" && plain(all[i] as string)) {
					const more = next() as string;
					limit(byteLen(text) + byteLen(more) + 1, STRING_LIMIT);
					text += ` ${more}`;
				}
				limit(byteLen(text), STRING_LIMIT);
				insert(`${key}/p:${paragraph}`, { type: "text", text: splitWhitespace(text).join(" ") }, BLOCK_LIMIT);
				paragraph += 1;
			} else fail("UnsupportedSyntax");
		}
		if (retained.size === 0) fail("MissingHistory");
	}
	return { retained, complete: null, gaps: [reason] };
}

export function compareLegacy(old: LegacyEvidence, now: StudyObservation): ContentComparison {
	const invalid = validate(now);
	if (invalid !== null) return { verdict: "Unknown", reason: invalid };
	if (old.complete !== null) return compareKnown(old.complete, now);
	for (const slot of sortedKeys(old.retained)) {
		const tokens = old.retained.get(slot) as StudyToken[];
		if (slot.endsWith("/target")) {
			const b = now.blocks.get(slot.slice(0, -"/target".length));
			if (b === undefined) continue;
			let t = b.generated_target;
			if (t === null) {
				const first = b.payload.find((x) => x.type === "link-start");
				t = first?.type === "link-start" ? first.target : null;
			}
			if (t !== null && !(tokens.length === 1 && tokenEq(tokens[0] as StudyToken, { type: "link-start", target: t }))) return { verdict: "Changed" };
			continue;
		}
		const para = rsplitOnce(slot, "/p:");
		if (para !== undefined) {
			const b = now.blocks.get(para[0]);
			const n = parseUsize(para[1]);
			if (b === undefined || n === undefined) continue;
			const paragraphs: (string | null)[] = [];
			let inside = false;
			let simple = true;
			let text = "";
			for (const t of b.payload) {
				if (t.type === "start" && t.tag.tag === "paragraph") {
					inside = true;
					simple = true;
					text = "";
				} else if (t.type === "end" && t.tag.tag === "paragraph") {
					paragraphs.push(simple ? text : null);
					inside = false;
				} else if (t.type === "text" && inside) text += t.text;
				else if (t.type === "anchor" && inside) {
					// anchors keep a paragraph simple
				} else if (inside) simple = false;
			}
			const found = n < BigInt(paragraphs.length) ? paragraphs[Number(n)] : undefined;
			if (typeof found === "string" && !(tokens.length === 1 && tokenEq(tokens[0] as StudyToken, { type: "text", text: found }))) {
				return { verdict: "Changed" };
			}
			continue;
		}
		const codeSlot = rsplitOnce(slot, "/code:");
		if (codeSlot !== undefined) {
			const b = now.blocks.get(codeSlot[0]);
			const n = parseUsize(codeSlot[1]);
			if (b === undefined || n === undefined) continue;
			const blocks = b.payload.filter((t) => t.type === "code" && t.block);
			const found = n < BigInt(blocks.length) ? blocks[Number(n)] : undefined;
			const old0 = tokens[0];
			if (found?.type === "code" && tokens.length === 1 && old0?.type === "code") {
				if (trimEndMatches(found.text, "\n") !== trimEndMatches(old0.text, "\n")) return { verdict: "Changed" };
			}
		}
	}
	return { verdict: "Unknown", reason: old.gaps[0] ?? "MissingHistory" };
}

// ---------- sidecar codec ----------

/** toml_writer 1.1 `TomlStringBuilder::as_default`, as `toml_edit =0.25.15` prints a new string value. */
export function tomlString(s: string): string {
	let maxSingle = 0;
	let maxDouble = 0;
	let single = 0;
	let double = 0;
	let escapeCodes = false;
	let escape = false;
	let newline = false;
	for (const ch of s) {
		single = ch === "'" ? single + 1 : 0;
		double = ch === '"' ? double + 1 : 0;
		maxSingle = Math.max(maxSingle, single);
		maxDouble = Math.max(maxDouble, double);
		const c = ch.codePointAt(0) ?? 0;
		if (ch === "\\") escape = true;
		else if (ch === "\t") {
			// always allowed
		} else if (ch === "\n") newline = true;
		else if (c <= 0x1f || c === 0x7f) escapeCodes = true;
	}
	let encoding: "basic" | "literal" | "ml-basic" | "ml-literal";
	if (!escapeCodes && !escape && maxDouble === 0 && !newline) encoding = "basic";
	else if (!escapeCodes && maxSingle === 0 && !newline) encoding = "literal";
	else if (!escapeCodes && !escape && maxDouble <= 2) encoding = "ml-basic";
	else if (!escapeCodes && maxSingle <= 2) encoding = "ml-literal";
	else encoding = newline ? "ml-basic" : "basic";
	const ml = encoding === "ml-basic" || encoding === "ml-literal";
	const delimiter = { basic: '"', literal: "'", "ml-basic": '"""', "ml-literal": "'''" }[encoding];
	let out = delimiter + (newline && ml ? "\n" : "");
	if (encoding === "literal" || encoding === "ml-literal") out += s;
	else {
		const maxQuotes = ml ? 2 : 0;
		let quotes = 0;
		for (const ch of s) {
			if (ch === '"') {
				quotes += 1;
				if (quotes > maxQuotes) {
					out += '\\"';
					quotes = 0;
					continue;
				}
				out += ch;
				continue;
			}
			quotes = 0;
			const c = ch.codePointAt(0) ?? 0;
			if (ch === "\b") out += "\\b";
			else if (ch === "\t") out += "\\t";
			else if (ch === "\n") out += ml ? "\n" : "\\n";
			else if (ch === "\f") out += "\\f";
			else if (ch === "\r") out += "\\r";
			else if (ch === "\\") out += "\\\\";
			else if (c <= 0x1f || c === 0x7f) out += `\\u${c.toString(16).toUpperCase().padStart(4, "0")}`;
			else out += ch;
		}
	}
	return out + delimiter;
}

type Inline = [string, string][];
const inline = (pairs: Inline) => `{ ${pairs.map(([k, v]) => `${k} = ${v}`).join(", ")} }`;

function encodeTarget(t: LinkTarget): string {
	const pairs: Inline =
		t.kind === "web"
			? [
					["tag", tomlString("web")],
					["url_without_fragment", tomlString(t.url_without_fragment)],
				]
			: [
					["tag", tomlString("moodle")],
					["owner_id", tomlString(t.owner_id)],
					["endpoint", tomlString(t.endpoint)],
				];
	if (t.fragment !== null) pairs.push(["fragment", tomlString(t.fragment)]);
	return inline(pairs);
}

function encodeTag(tag: StudyTag, pairs: Inline): void {
	if (tag.tag === "heading") pairs.push(["level", String(tag.level)]);
	else if (tag.tag === "ordered-list") pairs.push(["start", String(tag.start)]);
	else if (tag.tag === "cell" || tag.tag === "header-cell") {
		pairs.push(["rowspan", String(tag.rowspan)]);
		pairs.push(["colspan", String(tag.colspan)]);
	}
	pairs.push(["tag", tomlString(tag.tag)]);
}

function encodeToken(t: StudyToken): string {
	const pairs: Inline = [];
	switch (t.type) {
		case "start":
		case "end":
			encodeTag(t.tag, pairs);
			break;
		case "text":
			pairs.push(["text", tomlString(t.text)]);
			break;
		case "code":
			pairs.push(["block", String(t.block)]);
			pairs.push(["text", tomlString(t.text)]);
			if (t.language !== null) pairs.push(["language", tomlString(t.language)]);
			break;
		case "anchor":
			pairs.push(["id", tomlString(t.id)]);
			break;
		case "link-start":
			pairs.push(["target", encodeTarget(t.target)]);
			break;
		case "link-end":
			break;
		case "image":
			pairs.push(["target", encodeTarget(t.target)]);
			pairs.push(["alt", tomlString(t.alt)]);
			break;
	}
	pairs.push(["type", tomlString(t.type)]);
	return inline(pairs);
}

function sourceName(k: SourceKind): string {
	return k.startsWith("activity:") ? k.slice("activity:".length) : k;
}

function validRef(s: string): boolean {
	const rest = s.startsWith("version:") ? s.slice(8) : s.startsWith("candidate:candidate-") ? s.slice(20) : undefined;
	if (rest === undefined) return false;
	const n = parseUsize(rest);
	return n !== undefined && n > 0n;
}

/** `refresh::encode_observation`: the `study-source-v1` sidecar bytes. */
export function encodeObservation(o: StudyObservation, artifact: string, publication: string): Uint8Array {
	validateOrThrow(o);
	inert(artifact, ID_LIMIT);
	if (!validRef(publication)) fail("ForeignEvidence");
	let root = "";
	for (const [k, v] of [
		["format", FORMAT],
		["artifact_id", artifact],
		["owner_source_id", o.owner_source_id],
		["semantic_kind", o.kind],
		["publication_ref", publication],
	] as const) {
		root += `${k} = ${tomlString(v)}\n`;
	}
	let tables = "";
	if (o.organisation.length === 0) root += "organisation = []\n";
	else {
		for (const r of o.organisation) {
			tables += `\n[[organisation]]\nsource_id = ${tomlString(r.source_id)}\ntitle = ${tomlString(r.title)}\nposition = ${r.position}\n`;
			if (r.section_id !== null) tables += `section_id = ${tomlString(r.section_id)}\n`;
		}
	}
	if (o.blocks.size === 0) root += "blocks = []\n";
	else {
		for (const key of sortedKeys(o.blocks)) {
			const b = o.blocks.get(key) as StudyBlock;
			tables += `\n[[blocks]]\nkey = ${tomlString(key)}\nsource_id = ${tomlString(b.source_id)}\nsource_kind = ${tomlString(sourceName(b.source_kind))}\nsurface = ${tomlString(b.surface)}\n`;
			if (b.generated_target !== null) tables += `generated_target = ${encodeTarget(b.generated_target)}\n`;
			tables += `tokens = [${b.payload.map(encodeToken).join(", ")}]\n`;
		}
	}
	const bytes = utf8(root + tables);
	limit(bytes.length, SIDECAR_LIMIT);
	return bytes;
}

type Obj = { readonly [k: string]: TomlValue };
const isObj = (v: TomlValue | undefined): v is Obj =>
	v !== undefined && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array) && v.constructor === Object;

interface Getter {
	get(k: string): TomlValue | undefined;
	has(k: string): boolean;
}
function tableGetter(t: Table): Getter {
	return { get: (k) => (t.hasValue(k) ? t.value(k) : undefined), has: (k) => t.has(k) };
}
function objGetter(o: Obj): Getter {
	return { get: (k) => (Object.hasOwn(o, k) ? o[k] : undefined), has: (k) => Object.hasOwn(o, k) };
}

function str(t: Getter, k: string): string {
	const v = t.get(k);
	return typeof v === "string" ? v : fail("CorruptHistory");
}
function optional(t: Getter, k: string): string | null {
	if (!t.has(k)) return null;
	const v = t.get(k);
	return typeof v === "string" ? v : fail("CorruptHistory");
}
function integer(t: Getter, k: string): number {
	const v = t.get(k);
	if (typeof v !== "bigint" || v < 0n || v > 0xffffffffn) fail("CorruptHistory");
	return Number(v);
}

function decodeTarget(v: TomlValue | undefined): LinkTarget {
	if (!isObj(v)) fail("CorruptHistory");
	const t = objGetter(v);
	const fragment = optional(t, "fragment");
	let target: LinkTarget;
	const tag = str(t, "tag");
	if (tag === "web") target = { kind: "web", url_without_fragment: str(t, "url_without_fragment"), fragment };
	else if (tag === "moodle") target = { kind: "moodle", owner_id: str(t, "owner_id"), endpoint: str(t, "endpoint"), fragment };
	else fail("CorruptHistory");
	validateTarget(target);
	return target;
}

const DECODE_SIMPLE = new Set([
	"paragraph",
	"quote",
	"unordered-list",
	"list-item",
	"definition-list",
	"definition-term",
	"definition-description",
	"table",
	"row",
	"break",
	"rule",
	"deleted",
]);

function decodeTag(t: Getter): StudyTag {
	const name = str(t, "tag");
	let tag: StudyTag;
	if (DECODE_SIMPLE.has(name)) tag = { tag: name } as StudyTag;
	else if (name === "heading") {
		const level = integer(t, "level");
		if (level > 255) fail("CorruptHistory");
		tag = { tag: "heading", level };
	} else if (name === "ordered-list") tag = { tag: "ordered-list", start: integer(t, "start") };
	else if (name === "cell" || name === "header-cell") {
		const rowspan = integer(t, "rowspan");
		const colspan = integer(t, "colspan");
		tag = { tag: name, rowspan, colspan };
	} else fail("CorruptHistory");
	validateTag(tag);
	return tag;
}

const ALLOWED_KEYS: Readonly<Record<string, readonly string[]>> = {
	start: ["type", "tag", "level", "start", "rowspan", "colspan"],
	end: ["type", "tag", "level", "start", "rowspan", "colspan"],
	text: ["type", "text"],
	code: ["type", "block", "language", "text"],
	anchor: ["type", "id"],
	"link-start": ["type", "target"],
	"link-end": ["type"],
	image: ["type", "target", "alt"],
};

function decodeToken(v: TomlValue): StudyToken {
	if (!isObj(v)) fail("CorruptHistory");
	const t = objGetter(v);
	const type = str(t, "type");
	const allowed = Object.hasOwn(ALLOWED_KEYS, type) ? ALLOWED_KEYS[type] : fail("CorruptHistory");
	if (Object.keys(v).some((k) => !(allowed as readonly string[]).includes(k))) fail("UnsupportedSyntax");
	switch (type) {
		case "start":
			return { type: "start", tag: decodeTag(t) };
		case "end":
			return { type: "end", tag: decodeTag(t) };
		case "text":
			return { type: "text", text: str(t, "text") };
		case "code": {
			const block = t.get("block");
			if (typeof block !== "boolean") fail("CorruptHistory");
			const language = optional(t, "language");
			return { type: "code", block, language, text: str(t, "text") };
		}
		case "anchor":
			return { type: "anchor", id: str(t, "id") };
		case "link-start":
			return { type: "link-start", target: decodeTarget(t.has("target") ? t.get("target") : fail("CorruptHistory")) };
		case "link-end":
			return { type: "link-end" };
		default: {
			const target = decodeTarget(t.has("target") ? t.get("target") : fail("CorruptHistory"));
			return { type: "image", target, alt: str(t, "alt") };
		}
	}
}

function rows(d: TomlDocument, k: string): Table[] {
	const aot = d.root.aot(k);
	if (aot !== undefined) return aot;
	if (!d.root.has(k)) fail("CorruptHistory");
	const v = d.root.hasValue(k) ? d.root.value(k) : undefined;
	if (Array.isArray(v) && v.length === 0) return [];
	return fail("CorruptHistory");
}

function parseKind(s: string): SemanticKind {
	if (s === "root" || s === "activity" || s === "binary") return s;
	return fail("CorruptHistory");
}

const SOURCE_KINDS: Readonly<Record<string, SourceKind>> = {
	course: "course",
	section: "section",
	page: "activity:page",
	assignment: "activity:assignment",
	folder: "activity:folder",
	resource: "activity:resource",
	"link-only": "activity:link-only",
	label: "activity:label",
};
const SURFACES = new Set<string>(["section-summary", "activity-inline", "activity-detail"]);

/** `refresh::decode_observation`. */
export function decodeObservation(bytes: Uint8Array, artifact: string, owner: string, kind: SemanticKind, publication: string): StudyObservation {
	limit(bytes.length, SIDECAR_LIMIT);
	const text = fromUtf8(bytes) ?? fail("CorruptHistory");
	let d: TomlDocument;
	try {
		d = TomlDocument.parse(text);
	} catch {
		return fail("CorruptHistory");
	}
	const root = tableGetter(d.root);
	if (str(root, "format") !== FORMAT) fail("UnsupportedFormat");
	if (
		!validRef(publication) ||
		str(root, "artifact_id") !== artifact ||
		str(root, "owner_source_id") !== owner ||
		str(root, "publication_ref") !== publication ||
		parseKind(str(root, "semantic_kind")) !== kind
	)
		fail("ForeignEvidence");
	const o: StudyObservation = { owner_source_id: owner, kind, blocks: new Map(), organisation: [] };
	const org = rows(d, "organisation");
	limit(org.length, TOKEN_LIMIT);
	for (const r of org) {
		const g = tableGetter(r);
		const source_id = str(g, "source_id");
		const title = str(g, "title");
		const section_id = optional(g, "section_id");
		const position = integer(g, "position");
		o.organisation.push({ source_id, title, section_id, position });
	}
	const blocks = rows(d, "blocks");
	limit(blocks.length, BLOCK_LIMIT);
	let count = o.organisation.length;
	for (const b of blocks) {
		const g = tableGetter(b);
		const source_kind = SOURCE_KINDS[str(g, "source_kind")] ?? fail("CorruptHistory");
		const surface = str(g, "surface");
		if (!SURFACES.has(surface)) fail("CorruptHistory");
		const array = g.get("tokens");
		if (!Array.isArray(array)) fail("CorruptHistory");
		count += array.length;
		limit(count, TOKEN_LIMIT);
		const tokens = (array as TomlValue[]).map(decodeToken);
		const source_id = str(g, "source_id");
		let generated: LinkTarget | null = null;
		if (g.has("generated_target")) generated = decodeTarget(b.hasValue("generated_target") ? g.get("generated_target") : fail("CorruptHistory"));
		const key = str(g, "key");
		if (o.blocks.has(key)) fail("CorruptHistory");
		o.blocks.set(key, { source_id, source_kind, surface: surface as Surface, generated_target: generated, payload: tokens });
	}
	validateOrThrow(o);
	return o;
}

export { byteCompare };
