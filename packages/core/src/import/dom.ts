// An HTML tree with the observable semantics of `scraper =0.27` (html5ever 0.39), built from parse5:
// - attributes sorted by qualified name (scraper's non-deterministic `Attributes`), first value wins;
// - classes from ASCII-whitespace splitting, sorted and deduplicated;
// - template contents live under a `fragment` child of the template element;
// - fragments are parsed in a `<body>` context below an `html` root element;
// - selectors match without quirks, descendant combinators only (the subset this crate uses);
// - `innerHtml` follows html5ever's serializer with `scripting_enabled: false`.

import { type DefaultTreeAdapterMap, defaultTreeAdapter, ErrorCodes, html as p5html, Parser, parse, type Token } from "parse5";
import { byteCompare, splitAsciiWhitespace, trim } from "../shared/text";
import { type SimToken, TreeErrorOracle } from "./treeerrors";

type P5Node = DefaultTreeAdapterMap["node"];
type P5Element = DefaultTreeAdapterMap["element"];
type P5Parent = DefaultTreeAdapterMap["parentNode"];

export const HTML_NS = "http://www.w3.org/1999/xhtml";

export interface DAttr {
	prefix: string | undefined;
	ns: string;
	name: string;
	value: string;
}

export interface DNode {
	kind: "document" | "fragment" | "element" | "text" | "comment" | "doctype";
	/** Element local name or doctype name. */
	name: string;
	ns: string;
	attrs: DAttr[];
	/** Text or comment data. */
	data: string;
	children: DNode[];
	parent: DNode | null;
	classCache?: string[];
}

function node(kind: DNode["kind"], parent: DNode | null): DNode {
	return { kind, name: "", ns: "", attrs: [], data: "", children: [], parent };
}

function compareAttr(a: DAttr, b: DAttr): number {
	if (a.prefix !== b.prefix) {
		if (a.prefix === undefined) return -1;
		if (b.prefix === undefined) return 1;
		return byteCompare(a.prefix, b.prefix);
	}
	return byteCompare(a.ns, b.ns) || byteCompare(a.name, b.name);
}

function convertChildren(from: P5Parent, to: DNode): void {
	for (const child of from.childNodes as P5Node[]) {
		const converted = convert(child, to);
		if (converted !== undefined) to.children.push(converted);
	}
}

function convert(n: P5Node, parent: DNode): DNode | undefined {
	switch (n.nodeName) {
		case "#text": {
			const t = node("text", parent);
			t.data = (n as DefaultTreeAdapterMap["textNode"]).value;
			return t;
		}
		case "#comment": {
			const c = node("comment", parent);
			c.data = (n as DefaultTreeAdapterMap["commentNode"]).data;
			return c;
		}
		case "#documentType": {
			const d = node("doctype", parent);
			d.name = (n as DefaultTreeAdapterMap["documentType"]).name;
			return d;
		}
		default: {
			if (!("tagName" in n)) return undefined;
			const el = n as P5Element;
			const e = node("element", parent);
			e.name = el.tagName;
			e.ns = el.namespaceURI;
			e.attrs = el.attrs
				.map((a) => ({ prefix: a.prefix, ns: a.namespace ?? "", name: a.name, value: a.value }))
				.sort(compareAttr);
			if (el.tagName === "template" && el.namespaceURI === HTML_NS) {
				const frag = node("fragment", e);
				convertChildren(defaultTreeAdapter.getTemplateContent(el as DefaultTreeAdapterMap["template"]), frag);
				e.children.push(frag);
			} else convertChildren(el, e);
			return e;
		}
	}
}

export interface Parsed {
	/** Document node; for fragments its single child is the `html` root element. */
	doc: DNode;
	root: DNode;
	errors: number;
}

/** `Html::parse_document`. */
export function parseDocument(html: string): Parsed {
	let errors = 0;
	const p5 = parse(html, { onParseError: () => errors++ });
	const doc = node("document", null);
	convertChildren(p5, doc);
	const root = doc.children.find((c) => c.kind === "element") ?? doc;
	return { doc, root, errors };
}

/**
 * parse5 codes that html5ever does not report: tree-construction codes (the oracle reports those the
 * html5ever way) and the input-stream checks html5ever only makes with `exact_errors`.
 */
const NOT_HTML5EVER_TOKENIZER = new Set<string>([
	ErrorCodes.abandonedHeadElementChild,
	ErrorCodes.closingOfElementWithOpenChildElements,
	ErrorCodes.disallowedContentInNoscriptInHead,
	ErrorCodes.endTagWithoutMatchingOpenElement,
	ErrorCodes.eofInElementThatCanContainOnlyText,
	ErrorCodes.misplacedDoctype,
	ErrorCodes.misplacedStartTagForHeadElement,
	ErrorCodes.missingDoctype,
	ErrorCodes.nestedNoscriptInHead,
	ErrorCodes.nonConformingDoctype,
	ErrorCodes.nonVoidHtmlElementStartTagWithTrailingSolidus,
	ErrorCodes.openElementsLeftAfterEof,
	ErrorCodes.controlCharacterInInputStream,
	ErrorCodes.noncharacterInInputStream,
	ErrorCodes.surrogateInInputStream,
]);

type Handler = Record<string, (token: never) => void>;

/** `Html::parse_fragment` (context `<body>`): `root` is the synthetic `html` element. `errors` counts
 * html5ever's errors: tokenizer errors from parse5 plus the tree-construction oracle. */
export function parseHtmlFragment(html: string): Parsed {
	let errors = 0;
	const context = defaultTreeAdapter.createElement("body", p5html.NS.HTML, []);
	const parser = Parser.getFragmentParser<DefaultTreeAdapterMap>(context, {
		onParseError: (e) => {
			if (!NOT_HTML5EVER_TOKENIZER.has(e.code)) errors++;
		},
	});
	const oracle = new TreeErrorOracle();
	const target = parser as unknown as Handler;
	const feed = (name: string, map: (t: never) => SimToken) => (token: never) => {
		oracle.feed(map(token));
		target[name]?.call(parser, token);
	};
	const tag = (t: Token.TagToken) => ({ name: t.tagName, attrs: t.attrs.map((a) => ({ name: a.name, value: a.value })) });
	const hooks: Handler = {
		onStartTag: feed("onStartTag", (t: Token.TagToken) => ({ t: "start", ...tag(t), selfClosing: t.selfClosing })),
		onEndTag: feed("onEndTag", (t: Token.TagToken) => ({ t: "end", name: t.tagName })),
		onCharacter: feed("onCharacter", () => ({ t: "chars", ws: false })),
		onWhitespaceCharacter: feed("onWhitespaceCharacter", () => ({ t: "chars", ws: true })),
		onNullCharacter: feed("onNullCharacter", () => ({ t: "null" })),
		onComment: feed("onComment", () => ({ t: "comment" })),
		onDoctype: feed("onDoctype", () => ({ t: "doctype" })),
		onEof: feed("onEof", () => ({ t: "eof" })),
	};
	const tokenizer = parser.tokenizer as unknown as { handler: unknown };
	tokenizer.handler = new Proxy(parser, {
		get(obj, prop, receiver) {
			if (typeof prop === "string" && Object.hasOwn(hooks, prop)) return hooks[prop];
			const v = Reflect.get(obj, prop, receiver);
			return typeof v === "function" ? v.bind(obj) : v;
		},
	});
	parser.tokenizer.write(html, true);
	const frag = parser.getFragment();
	if (oracle.failed) errors++;
	const doc = node("document", null);
	const root = node("element", doc);
	root.name = "html";
	root.ns = HTML_NS;
	doc.children.push(root);
	convertChildren(frag, root);
	return { doc, root, errors };
}

export function isElement(n: DNode, name?: string): boolean {
	return n.kind === "element" && (name === undefined || n.name === name);
}

/** `Element::attr`: a no-namespace attribute. */
export function attr(el: DNode, name: string): string | undefined {
	return el.attrs.find((a) => a.prefix === undefined && a.ns === "" && a.name === name)?.value;
}

/** `Element::classes`: sorted, deduplicated. */
export function classes(el: DNode): string[] {
	if (el.classCache === undefined) {
		const all = el.attrs.filter((a) => a.name === "class").flatMap((a) => splitAsciiWhitespace(a.value));
		el.classCache = [...new Set(all)].sort(byteCompare);
	}
	return el.classCache;
}

/** Preorder descendants, excluding `n` itself. */
export function* descendants(n: DNode): Generator<DNode> {
	for (const c of n.children) {
		yield c;
		yield* descendants(c);
	}
}

/** `ElementRef::text` joined (all descendant text nodes). */
export function rawText(n: DNode): string {
	let out = "";
	for (const d of descendants(n)) if (d.kind === "text") out += d.data;
	return out;
}

/** `moodle::text`: joined text, Rust-trimmed. */
export function text(n: DNode): string {
	return trim(rawText(n));
}

// ---------- selectors ----------

interface AttrSel {
	name: string;
	op: "" | "=" | "*=" | "^=";
	value: string;
}
interface Compound {
	tag?: string;
	ids: string[];
	classes: string[];
	attrs: AttrSel[];
}
type Complex = Compound[];

const cache = new Map<string, Complex[]>();

function parseSelector(css: string): Complex[] {
	const hit = cache.get(css);
	if (hit !== undefined) return hit;
	const list: Complex[] = [];
	for (const part of css.split(",")) {
		const complex: Complex = [];
		const re = /\s*([a-zA-Z0-9]+)?((?:[#.][-_a-zA-Z0-9]+|\[[-a-zA-Z0-9]+(?:(?:\*|\^)?=(?:'[^']*'|"[^"]*"))?\])*)/y;
		let src = part.trim();
		while (src !== "") {
			re.lastIndex = 0;
			const m = re.exec(src);
			if (m === null || m[0].trim() === "") throw new Error(`unsupported selector: ${css}`);
			const compound: Compound = { ids: [], classes: [], attrs: [] };
			if (m[1] !== undefined) compound.tag = m[1].toLowerCase();
			for (const s of (m[2] ?? "").match(/[#.][-_a-zA-Z0-9]+|\[[^\]]+\]/g) ?? []) {
				if (s.startsWith("#")) compound.ids.push(s.slice(1));
				else if (s.startsWith(".")) compound.classes.push(s.slice(1));
				else {
					const a = /^\[([-a-zA-Z0-9]+)(?:(\*=|\^=|=)(?:'([^']*)'|"([^"]*)"))?\]$/.exec(s);
					if (a === null) throw new Error(`unsupported selector: ${css}`);
					compound.attrs.push({ name: a[1] ?? "", op: (a[2] ?? "") as AttrSel["op"], value: a[3] ?? a[4] ?? "" });
				}
			}
			complex.push(compound);
			src = src.slice(m[0].length).trimStart();
		}
		list.push(complex);
	}
	cache.set(css, list);
	return list;
}

function matchesCompound(el: DNode, c: Compound): boolean {
	if (el.kind !== "element") return false;
	if (c.tag !== undefined && el.name !== c.tag) return false;
	for (const id of c.ids) if (attr(el, "id") !== id) return false;
	const cls = classes(el);
	for (const k of c.classes) if (!cls.includes(k)) return false;
	for (const a of c.attrs) {
		const v = attr(el, a.name);
		if (v === undefined) return false;
		if (a.op === "=" && v !== a.value) return false;
		if (a.op === "*=" && (a.value === "" || !v.includes(a.value))) return false;
		if (a.op === "^=" && (a.value === "" || !v.startsWith(a.value))) return false;
	}
	return true;
}

function parentElement(n: DNode): DNode | null {
	const p = n.parent;
	return p !== null && p.kind === "element" ? p : null;
}

function matchesComplex(el: DNode, complex: Complex): boolean {
	const last = complex[complex.length - 1];
	if (last === undefined || !matchesCompound(el, last)) return false;
	let cur: DNode | null = el;
	for (let i = complex.length - 2; i >= 0; i--) {
		const c = complex[i] as Compound;
		cur = parentElement(cur as DNode);
		while (cur !== null && !matchesCompound(cur, c)) cur = parentElement(cur);
		if (cur === null) return false;
	}
	return true;
}

export function matches(el: DNode, css: string): boolean {
	return parseSelector(css).some((c) => matchesComplex(el, c));
}

/** `ElementRef::select` (descendants of `scope`) or `Html::select` (pass the document node). */
export function select(scope: DNode, css: string): DNode[] {
	const list = parseSelector(css);
	const out: DNode[] = [];
	for (const d of descendants(scope)) if (d.kind === "element" && list.some((c) => matchesComplex(d, c))) out.push(d);
	return out;
}

export function selectFirst(scope: DNode, css: string): DNode | undefined {
	const list = parseSelector(css);
	for (const d of descendants(scope)) if (d.kind === "element" && list.some((c) => matchesComplex(d, c))) return d;
	return undefined;
}

// ---------- serialization ----------

const VOID = new Set([
	"area",
	"base",
	"basefont",
	"bgsound",
	"br",
	"col",
	"embed",
	"frame",
	"hr",
	"img",
	"input",
	"keygen",
	"link",
	"meta",
	"param",
	"source",
	"track",
	"wbr",
]);
const RAW = new Set(["style", "script", "xmp", "iframe", "noembed", "noframes", "plaintext"]);
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";
const XLINK_NS = "http://www.w3.org/1999/xlink";

function escape(s: string, attrMode: boolean): string {
	let out = "";
	for (const ch of s) {
		if (ch === "&") out += "&amp;";
		else if (ch === "\u00a0") out += "&nbsp;";
		else if (ch === '"' && attrMode) out += "&quot;";
		else if (ch === "<") out += "&lt;";
		else if (ch === ">") out += "&gt;";
		else out += ch;
	}
	return out;
}

function serializeNode(n: DNode, parentHtmlName: string | undefined, out: string[]): void {
	switch (n.kind) {
		case "text":
			out.push(parentHtmlName !== undefined && RAW.has(parentHtmlName) ? n.data : escape(n.data, false));
			return;
		case "comment":
			out.push(`<!--${n.data}-->`);
			return;
		case "doctype":
			out.push(`<!DOCTYPE ${n.name}>`);
			return;
		case "fragment":
		case "document":
			for (const c of n.children) serializeNode(c, parentHtmlName, out);
			return;
		case "element": {
			out.push(`<${n.name}`);
			for (const a of n.attrs) {
				out.push(" ");
				if (a.ns === XML_NS) out.push("xml:");
				else if (a.ns === XMLNS_NS) {
					if (a.name !== "xmlns") out.push("xmlns:");
				} else if (a.ns === XLINK_NS) out.push("xlink:");
				else if (a.ns !== "") out.push("unknown_namespace:");
				out.push(`${a.name}="${escape(a.value, true)}"`);
			}
			out.push(">");
			const html = n.ns === HTML_NS ? n.name : undefined;
			if (html !== undefined && VOID.has(html)) return;
			for (const c of n.children) serializeNode(c, html, out);
			out.push(`</${n.name}>`);
			return;
		}
	}
}

/** `ElementRef::inner_html`. */
export function innerHtml(el: DNode): string {
	const out: string[] = [];
	for (const c of el.children) serializeNode(c, undefined, out);
	return out.join("");
}
