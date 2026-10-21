// Port of `htmd =0.5.5` (Pure translation mode, inlined links, fenced code, ATX headings) over a parse5
// document tree. Chosen over turndown: turndown re-parses with domino and collapses whitespace in its own
// pre-pass, while htmd normalises inline whitespace, merges adjacent inline elements and pads list
// markers in the walker; reproducing those through turndown rules meant re-implementing each handler.

import { attr, type DNode, parseDocument } from "./dom";
import { lines, trimEndMatches, trimMatches, trimStart, trimStartMatches, trimEnd, charCount } from "../shared/text";

export interface HtmdOptions {
	olNumberSpacing: number;
	ulBulletSpacing: number;
	bullet: "*" | "-";
}

export const HTMD_DEFAULT: HtmdOptions = { olNumberSpacing: 2, ulBulletSpacing: 3, bullet: "*" };

const DOC_WS = "\t\n\r ";
const trimDoc = (s: string) => trimMatches(s, DOC_WS);
const trimStartDoc = (s: string) => trimStartMatches(s, DOC_WS);
const trimEndDoc = (s: string) => trimEndMatches(s, DOC_WS);

const BLOCK = new Set(
	"address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu menuitem nav noframes ol optgroup option p param pre script search section style summary table tbody td textarea tfoot th thead title tr track ul".split(
		" ",
	),
);
const BLOCK_HANDLER = new Set(
	"address article aside base basefont center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form frame frameset header iframe legend link main menu menuitem nav noframes optgroup option param script search section style summary textarea tfoot title track".split(
		" ",
	),
);
const HANDLED = new Set([
	..."img a ol ul li blockquote code strong b i em h1 h2 h3 h4 h5 h6 br hr table td th tr tbody thead caption p pre head body html span".split(" "),
	...BLOCK_HANDLER,
]);

export function isBlockElement(tag: string): boolean {
	return BLOCK.has(tag);
}

function tagName(n: DNode): string | undefined {
	if (n.kind === "document") return "html";
	if (n.kind === "element") return n.name;
	return undefined;
}

function isInsidePre(n: DNode): boolean {
	for (let p = n.parent; p !== null; p = p.parent) {
		const t = tagName(p);
		if (t === "pre" || t === "code") return true;
	}
	return false;
}

interface Out {
	s: string;
}

class Converter {
	constructor(readonly options: HtmdOptions) {}

	/** `Handlers::handle`. */
	handle(n: DNode): string {
		const out: Out = { s: "" };
		this.walkNode(n, out, undefined, true, false);
		return out.s;
	}

	/** `Handlers::walk_children`. */
	walkChildrenOf(n: DNode): string {
		const out: Out = { s: "" };
		const tag = tagName(n);
		const isBlock = tag !== undefined && isBlockElement(tag);
		const isPre = tag === "pre" || tag === "code" || isInsidePre(n);
		this.walkChildren(n, out, isBlock, isPre);
		return out.s;
	}

	walkNode(n: DNode, out: Out, parentTag: string | undefined, trimLeadingSpaces: boolean, isPre: boolean): void {
		switch (n.kind) {
			case "document":
				this.walkChildren(n, out, true, false);
				out.s = trimEndDoc(out.s);
				return;
			case "text": {
				const text = n.data;
				if (isPre) {
					out.s += parentTag === "pre" ? escapePreText(text) : text;
					return;
				}
				const lastEndsWithSpace = out.s.endsWith(" ");
				if (isPlainText(text)) {
					const t = trimLeadingSpaces || (text.startsWith(" ") && lastEndsWithSpace) ? trimStartMatches(text, " ") : text;
					out.s += t;
					return;
				}
				const t = compressWhitespace(escapeIfNeeded(text));
				const add = trimLeadingSpaces || (t.startsWith(" ") && lastEndsWithSpace) ? trimStartMatches(t, " ") : t;
				out.s += add;
				return;
			}
			case "element": {
				const tag = n.name;
				if (tag === "span" && !isMathSpan(n)) {
					const content: Out = { s: "" };
					const pre = isPre || (parentTag === undefined && isInsidePre(n));
					this.walkChildren(n, content, false, pre);
					appendNormalized(out, trimMatches(content.s, "\n"), pre);
					return;
				}
				if (!HANDLED.has(tag)) {
					const content: Out = { s: "" };
					const pre = isPre || (parentTag === undefined && isInsidePre(n));
					this.walkChildren(n, content, isBlockElement(tag), pre);
					appendNormalized(out, content.s, pre);
					return;
				}
				const res = this.handleElement(n, tag);
				if (res !== null && (res !== "" || tag !== "head")) appendNormalized(out, res, isPre);
				return;
			}
			default:
				return;
		}
	}

	walkChildren(n: DNode, out: Out, isParentBlock: boolean, isPre: boolean): void {
		const children = n.children;
		if (children.length > 1) {
			let index = 1;
			while (index < children.length) {
				const text = canCombine(children[index - 1] as DNode, children[index] as DNode);
				if (text !== undefined) {
					children.splice(index, 1);
					index -= 1;
					const first = (children[index] as DNode).children[0] as DNode;
					first.data += text;
				}
				index += 1;
			}
		}
		let trimLeading = !isPre && isParentBlock;
		const tag = tagName(n);
		for (const child of [...children]) {
			const isBlock = child.kind === "element" && isBlockElement(child.name);
			if (isBlock) out.s = trimEndMatches(out.s, " ");
			const before = out.s.length;
			this.walkNode(child, out, tag, trimLeading, isPre);
			if (out.s.length > before) trimLeading = isBlock;
		}
	}

	handleElement(n: DNode, tag: string): string | null {
		switch (tag) {
			case "img":
				return this.img(n);
			case "a":
				return this.anchor(n);
			case "ol":
			case "ul":
				return this.list(n, tag);
			case "li":
				return this.listItem(n);
			case "blockquote": {
				const content = trimEndDoc(trimStartMatches(this.walkChildrenOf(n), "\n"));
				return `\n\n${lines(content)
					.map((l) => `> ${l}`)
					.join("\n")}\n\n`;
			}
			case "code":
				return this.code(n);
			case "strong":
			case "b":
				return this.emphasis(n, "**");
			case "i":
			case "em":
				return this.emphasis(n, "*");
			case "h1":
			case "h2":
			case "h3":
			case "h4":
			case "h5":
			case "h6": {
				const level = Number(tag.charAt(1));
				const content = trimMatches(trimDoc(this.walkChildrenOf(n)), "\n");
				return `\n\n${"#".repeat(level)} ${content}\n\n`;
			}
			case "br":
				return "  \n";
			case "hr":
				return "\n\n* * *\n\n";
			case "table":
				return this.table(n);
			case "span": {
				const only = n.children[0];
				if (isMathSpan(n) && n.children.length === 1 && only?.kind === "text") {
					return n.attrs[0]?.value === "math math-inline" ? `$${only.data}$` : `$$${only.data}$$`;
				}
				return trimMatches(this.walkChildrenOf(n), "\n");
			}
			default:
				// td th tr tbody thead caption p pre head body html and the CommonMark block elements.
				return `\n\n${trimMatches(this.walkChildrenOf(n), "\n")}\n\n`;
		}
	}

	img(n: DNode): string | null {
		let link: string | undefined;
		let alt: string | undefined;
		let title: string | undefined;
		for (const a of n.attrs) {
			if (a.name === "href" || a.name === "src") link = a.value;
			else if (a.name === "alt") alt = a.value;
			else if (a.name === "title") title = a.value;
		}
		if (link === undefined) return null;
		const process = (t: string) =>
			lines(t)
				.map((l) => trimDoc(l).replaceAll('"', '\\"'))
				.filter((l) => l !== "")
				.join("\n");
		const l = link.replaceAll("(", "\\(").replaceAll(")", "\\)");
		const spaces = l.includes(" ");
		return `![${alt === undefined ? "" : process(alt)}](${spaces ? "<" : ""}${l}${spaces ? ">" : ""}${title === undefined ? "" : ` "${process(title)}"`})`;
	}

	anchor(n: DNode): string {
		let link: string | undefined;
		let title: string | undefined;
		for (const a of n.attrs) {
			if (a.name === "href") link = a.value;
			else if (a.name === "title") title = a.value;
		}
		if (link === undefined) return this.walkChildrenOf(n);
		const t = title === undefined ? undefined : processTitle(title);
		const dest = link.includes("(") || link.includes(")") ? link.replaceAll("(", "\\(").replaceAll(")", "\\)") : link;
		const content = trimStartDoc(this.walkChildrenOf(n));
		const body = trimEndDoc(content);
		const trailing = content.slice(body.length);
		const spaces = dest.includes(" ");
		return `[${body}](${spaces ? "<" : ""}${dest}${spaces ? ">" : ""}${t === undefined ? "" : ` "${t}"`})${trailing}`;
	}

	list(n: DNode, tag: string): string | null {
		const parentIsLi = n.parent !== null && tagName(n.parent) === "li";
		const content = tag === "ol" ? this.olContent(n) : this.walkChildrenOf(n);
		const trimmed = trimMatches(content, "\n");
		if (trimmed === "") return null;
		return parentIsLi ? `\n${trimmed}\n` : `\n\n${trimmed}\n\n`;
	}

	olContent(n: DNode): string {
		const buffer: { text: string; isLi: boolean }[] = [];
		let liCount = 0;
		const startAttr = n.attrs.find((a) => a.name === "start");
		let start = 1;
		if (startAttr !== undefined) start = Math.max(parseI32Or1(startAttr.value), 1);
		for (const child of n.children) {
			const text = this.handle(child);
			const isLi = child.kind === "element" && child.name === "li";
			if (isLi) liCount++;
			buffer.push({ text, isLi });
		}
		const highest = start + liCount - 1;
		let current = start - 1;
		const contents = buffer.map((c) => {
			if (!c.isLi) return c.text;
			current += 1;
			return this.olMarker(c.text, current, highest);
		});
		return joinBlocks(contents);
	}

	olMarker(content: string, index: number, highest: number): string {
		const idx = String(index);
		const spacing = " ".repeat(this.options.olNumberSpacing + digits(highest) - idx.length);
		const body = indentExceptFirstLine(trimStartMatches(content, "\n"), idx.length + 1 + spacing.length);
		return `\n${idx}.${spacing}${body}`;
	}

	listItem(n: DNode): string {
		const content = trimStartDoc(this.walkChildrenOf(n));
		if (n.parent !== null && tagName(n.parent) === "ol") return `\n${content}\n`;
		const marker = this.options.bullet;
		const spacing = " ".repeat(this.options.ulBulletSpacing);
		return `\n${marker}${spacing}${indentExceptFirstLine(content, marker.length + spacing.length)}`;
	}

	code(n: DNode): string {
		const parent = n.parent;
		if (parent !== null && tagName(parent) === "pre") {
			let content = this.walkChildrenOf(n);
			if (content.endsWith("\n")) content = content.slice(0, -1);
			const fence = fenceMarker(content);
			const lang = languageOf(n) ?? (parent.kind === "element" ? languageOf(parent) : undefined);
			return `${fence}${lang ?? ""}\n${content}\n${fence}`;
		}
		const content = trimDoc(this.walkChildrenOf(n));
		const delimiter = inlineCodeDelimiter(content);
		const padding = content.startsWith("`") || content.endsWith("`");
		return padding ? `${delimiter} ${content} ${delimiter}` : `${delimiter}${content}${delimiter}`;
	}

	emphasis(n: DNode, marker: string): string | null {
		const content = this.walkChildrenOf(n);
		if (content === "") return null;
		const a = trimStart(content);
		const lead = content.slice(0, content.length - a.length);
		const body = trimEnd(a);
		const trail = a.slice(body.length);
		if (body === "") return null;
		return `${lead}${marker}${body}${marker}${trail}`;
	}

	table(n: DNode): string | null {
		if (!hasExplicitHeaders(n) || isInsideTableCell(n)) return this.walkChildrenOf(n);
		const captions: string[] = [];
		let headers: string[] = [];
		const rows: string[][] = [];
		let hasThead = false;
		const elements = (p: DNode) => p.children.filter((c) => c.kind === "element");
		for (const child of elements(n)) {
			switch (child.name) {
				case "caption":
					captions.push(trimDoc(this.handle(child)));
					break;
				case "thead": {
					const row = child.children.find((c) => tagName(c) === "tr") ?? child;
					hasThead = true;
					headers = this.cells(row, "th");
					if (headers.length === 0) headers = this.cells(row, "td");
					break;
				}
				case "tbody":
				case "tfoot":
					for (const row of elements(child)) {
						if (row.name !== "tr") continue;
						if (!hasThead && headers.length === 0) {
							headers = this.cells(row, "th");
							hasThead = headers.length > 0;
							if (hasThead) continue;
						}
						const cells = this.cells(row, "td");
						if (cells.length > 0) rows.push(cells);
					}
					break;
				case "tr":
					if (!hasThead && headers.length === 0) {
						headers = this.cells(child, "th");
						if (headers.length === 0) {
							const cells = this.cells(child, "td");
							if (cells.length > 0) headers = cells;
						}
						hasThead = headers.length > 0;
					} else {
						const cells = this.cells(child, "td");
						if (cells.length > 0) rows.push(cells);
					}
					break;
			}
		}
		const columns = Math.max(headers.length, ...rows.map((r) => r.length), 0);
		if ((rows.length === 0 && headers.length === 0) || columns === 0) {
			const content = trimMatches(this.walkChildrenOf(n), "\n");
			return content === "" ? null : `\n\n${content}\n\n`;
		}
		let md = "\n\n";
		for (const c of captions) md += `${c}\n`;
		const widths: number[] = Array.from({ length: columns }, () => 0);
		headers.forEach((h, i) => {
			widths[i] = charCount(h);
		});
		for (const row of rows) {
			row.slice(0, columns).forEach((c, i) => {
				widths[i] = Math.max(widths[i] ?? 0, charCount(c));
			});
		}
		const formatRow = (row: string[]) => {
			let line = "|";
			widths.forEach((w, i) => {
				const cell = row[i] === undefined ? "" : normalizeCell(row[i] as string);
				line += ` ${cell}${" ".repeat(Math.max(0, w - charCount(cell)))} |`;
			});
			return `${line}\n`;
		};
		if (headers.length > 0) {
			md += formatRow(headers);
			md += `|${widths.map((w) => ` ${"-".repeat(w)} |`).join("")}\n`;
		}
		for (const row of rows) md += formatRow(row);
		return `${md}\n`;
	}

	cells(row: DNode, tag: string): string[] {
		return row.children.filter((c) => c.kind === "element" && c.name === tag).map((c) => trimDoc(this.handle(c)));
	}
}

function parseI32Or1(s: string): number {
	if (!/^[+-]?[0-9]+$/.test(s)) return 1;
	const n = BigInt(s);
	return n >= -0x80000000n && n <= 0x7fffffffn ? Number(n) : 1;
}

/** `list::digits`, including its f32 rounding. */
function digits(num: number): number {
	if (num === 0) return 1;
	return Math.ceil(Math.fround(Math.log10(Math.fround(num + 1))));
}

function hasExplicitHeaders(n: DNode): boolean {
	const visit = (node: DNode, isRoot: boolean): boolean => {
		for (const child of node.children) {
			if (child.kind === "element") {
				if (!isRoot && child.name === "table") continue;
				if (child.name === "th" || child.name === "thead") return true;
			}
			if (visit(child, false)) return true;
		}
		return false;
	};
	return visit(n, true);
}

function isInsideTableCell(n: DNode): boolean {
	for (let p = n.parent; p !== null; p = p.parent) {
		const t = tagName(p);
		if (t === "td" || t === "th") return true;
	}
	return false;
}

function normalizeCell(content: string): string {
	return trimDoc(content.replaceAll("\n", " ").replaceAll("\r", "").replaceAll("|", "&#124;"));
}

function isMathSpan(n: DNode): boolean {
	const a = n.attrs[0];
	return n.attrs.length === 1 && a !== undefined && a.name === "class" && (a.value === "math math-inline" || a.value === "math math-display");
}

function processTitle(text: string): string {
	return lines(text)
		.map((l) => trimDoc(l))
		.filter((l) => l !== "")
		.map((l) => l.replaceAll('"', '\\"'))
		.join("\n");
}

function languageOf(n: DNode): string | undefined {
	const cls = attr(n, "class") ?? n.attrs.find((a) => a.name === "class")?.value;
	if (cls === undefined) return undefined;
	const found = cls.split(" ").find((c) => c.startsWith("language-"));
	return found === undefined ? undefined : found.split("-").slice(1).join("-");
}

function fenceMarker(content: string): string {
	let longest = 0;
	let run = 0;
	for (const ch of content) {
		if (ch === "`") {
			run++;
			longest = Math.max(longest, run);
		} else run = 0;
	}
	return "`".repeat(Math.max(3, longest + 1));
}

function inlineCodeDelimiter(content: string): string {
	const runs: number[] = [];
	let run = 0;
	let longest = 0;
	for (const ch of content) {
		if (ch === "`") {
			run++;
			longest = Math.max(longest, run);
		} else if (run > 0) {
			runs.push(run);
			run = 0;
		}
	}
	if (run > 0) runs.push(run);
	let len: number;
	if (content.startsWith("`") || content.endsWith("`")) len = longest + 1;
	else {
		len = 1;
		while (runs.includes(len)) len++;
	}
	return "`".repeat(len);
}

function canCombine(a: DNode, b: DNode): string | undefined {
	if (a.kind !== "element" || b.kind !== "element") return undefined;
	if (isBlockElement(a.name)) return undefined;
	const t1 = a.children[0];
	const t2 = b.children[0];
	if (a.children.length !== 1 || b.children.length !== 1 || t1?.kind !== "text" || t2?.kind !== "text") return undefined;
	if (a.name === "a") return undefined;
	const sameName =
		(a.name === b.name && a.ns === b.ns) ||
		(a.name === "i" && b.name === "em") ||
		(a.name === "em" && b.name === "i") ||
		(a.name === "b" && b.name === "strong") ||
		(a.name === "strong" && b.name === "b");
	if (!sameName) return undefined;
	if (a.name === "template" || b.name === "template") return undefined;
	if (a.attrs.length !== b.attrs.length) return undefined;
	for (let i = 0; i < a.attrs.length; i++) {
		const x = a.attrs[i] as DNode["attrs"][number];
		const y = b.attrs[i] as DNode["attrs"][number];
		if (x.name !== y.name || x.ns !== y.ns || x.prefix !== y.prefix || x.value !== y.value) return undefined;
	}
	return t2.data;
}

function appendNormalized(out: Out, content: string, isPre: boolean): void {
	if (out.s === "") {
		out.s = content;
		return;
	}
	const lastNewlines = out.s.length - trimEndMatches(out.s, "\n").length;
	const contentNewlines = content.length - trimStartMatches(content, "\n").length;
	const total = lastNewlines + contentNewlines;
	let c = content;
	if (total > 2) c = c.slice(Math.min(total - 2, contentNewlines));
	if (!isPre && lastNewlines === 0 && contentNewlines === 0 && out.s.endsWith(" ") && c.startsWith(" ")) c = c.slice(1);
	out.s += c;
}

function joinBlocks(contents: string[]): string {
	let result = "";
	for (const content of contents) {
		if (content === "") continue;
		const left = trimEndMatches(result, "\n");
		const right = trimStartMatches(content, "\n");
		const separator = Math.min(Math.max(result.length - left.length, content.length - right.length), 2);
		result = left + (separator === 1 ? "\n" : separator === 2 ? "\n\n" : "") + right;
	}
	return result;
}

function indentExceptFirstLine(text: string, indent: number): string {
	if (indent === 0) return text;
	const pad = " ".repeat(indent);
	return lines(text)
		.map((raw, i) => {
			const line = trimEndDoc(raw);
			return i === 0 || line === "" ? line : pad + line;
		})
		.join("\n");
}

function isPlainText(text: string): boolean {
	if (text === "") return true;
	if (/^[=~>\-+#0-9]/.test(text)) return false;
	let prevSpace = false;
	for (const ch of text) {
		if ("\\*_`[]<".includes(ch)) return false;
		if (ch === " ") {
			if (prevSpace) return false;
			prevSpace = true;
		} else if (ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\u000b") return false;
		else prevSpace = false;
	}
	return true;
}

function compressWhitespace(input: string): string {
	let out = "";
	let inWs = false;
	for (const ch of input) {
		if (ch === " " || ch === "\t" || ch === "\n" || ch === "\f" || ch === "\r") {
			if (!inWs) out += " ";
			inWs = true;
		} else {
			inWs = false;
			out += ch;
		}
	}
	return out;
}

function isAtxHeading(text: string): boolean {
	let prevHash = false;
	for (const ch of text) {
		if (ch === "#") prevHash = true;
		else if (ch === " ") return prevHash;
		else return false;
	}
	return false;
}

/** JS string index of the dot of a leading `1. ` ordered-list marker. */
function orderedItemDot(text: string): number | undefined {
	let prevNumeric = false;
	let dot = 0;
	let prevDot = false;
	let i = 0;
	for (const ch of text) {
		if (/\p{N}/u.test(ch)) {
			if (prevDot) return undefined;
			prevNumeric = true;
		} else if (ch === ".") {
			if (!prevNumeric) return undefined;
			dot = i;
			prevDot = true;
		} else if (ch === " ") {
			return prevDot ? dot : undefined;
		} else return undefined;
		i += ch.length;
	}
	return undefined;
}

function escapeHtml(src: string): string {
	if (!src.includes("<")) return src;
	let out = "";
	for (let i = 0; i < src.length; i++) {
		const ch = src.charAt(i);
		if (ch === "<" && shouldEscapeHtmlLike(src.slice(i + 1))) out += "\\";
		out += ch;
	}
	return out;
}

function shouldEscapeHtmlLike(rest: string): boolean {
	const next = rest.charAt(0);
	if (next === "") return false;
	if (next === "!") {
		const r = rest.slice(1);
		return !(r.startsWith("[CDATA[") || r.startsWith("\\[CDATA\\["));
	}
	if (next === "?") return true;
	if (next === "/") return /^[A-Za-z]/.test(rest.slice(1));
	return /^[A-Za-z]/.test(next);
}

function escapeIfNeeded(text: string): string {
	if (text === "") return text;
	const first = text.charAt(0);
	let need = "=~>-+#0123456789".includes(first);
	if (!need) need = /[\\*_`[\]]/.test(text);
	if (!need) return escapeHtml(text);
	let lead = false;
	if (first === "=" || first === "~" || first === ">") lead = true;
	else if (first === "-" || first === "+") lead = text.charAt(1) === " ";
	else if (first === "#") lead = isAtxHeading(text);
	let escaped = (lead ? "\\" : "") + text.replace(/[\\*_`[\]]/g, (c) => `\\${c}`);
	if (/[0-9]/.test(first)) {
		const dot = orderedItemDot(escaped);
		if (dot !== undefined) escaped = `${escaped.slice(0, dot)}\\.${escaped.slice(dot + 1)}`;
	}
	return escapeHtml(escaped);
}

function escapePreText(text: string): string {
	return text.startsWith("`") || text.startsWith("~") ? `\\${text}` : text;
}

/** `htmd::HtmlToMarkdown::convert` with the given options. */
export function htmlToMarkdown(html: string, options: HtmdOptions = HTMD_DEFAULT): string {
	const { doc } = parseDocument(html);
	const converter = new Converter(options);
	const out: Out = { s: "" };
	converter.walkNode(doc, out, undefined, true, false);
	return trimMatches(out.s, "\n");
}

/** `htmd::convert`. */
export function convert(html: string): string {
	return htmlToMarkdown(html, HTMD_DEFAULT);
}
