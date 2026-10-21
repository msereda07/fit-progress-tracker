// html5ever 0.39 tree-construction parse errors for fragments parsed in a `<body>` context (scraper's
// `Html::parse_fragment`), driven by parse5's token stream. parse5's `onParseError` reports tokenizer
// errors but almost none of the tree-construction errors html5ever reports (stray end tags, elements
// left open at EOF, misnesting, foster parenting, ...), and `refresh::payload` fails closed on any of
// them. This replays html5ever's insertion-mode rules (tree_builder/rules.rs and mod.rs) over the
// stack of open elements, the active formatting list and the template modes only, and stops at the
// first error, so only the error-free effects of each rule are modelled.

const HTML = "html";
const SVG = "svg";
const MATHML = "mathml";
type Ns = typeof HTML | typeof SVG | typeof MATHML;

interface El {
	ns: Ns;
	name: string;
}
type Attr = { name: string; value: string };
interface FmtTag {
	name: string;
	attrs: Attr[];
}
type Fmt = { marker: true } | { marker: false; el: El; tag: FmtTag };

export type SimToken =
	| { t: "start"; name: string; attrs: Attr[]; selfClosing: boolean }
	| { t: "end"; name: string }
	| { t: "chars"; ws: boolean }
	| { t: "null" }
	| { t: "comment" }
	| { t: "doctype" }
	| { t: "eof" };

type Mode =
	| "InBody"
	| "Text"
	| "InTable"
	| "InTableText"
	| "InCaption"
	| "InColumnGroup"
	| "InTableBody"
	| "InRow"
	| "InCell"
	| "InTemplate"
	| "InHead";

type Result = { k: "done" } | { k: "ack" } | { k: "reprocess"; mode: Mode; tok: SimToken };
const DONE: Result = { k: "done" };
const ACK: Result = { k: "ack" };

class ParseErrorFound extends Error {}
function err(): never {
	throw new ParseErrorFound("parse error");
}

const set = (s: string) => new Set(s.split(" "));
const HTML_DEFAULT_SCOPE = set("applet caption html table td th marquee object select template");
const TABLE_SCOPE = set("html table template");
const TABLE_BODY_CONTEXT = set("tbody tfoot thead template html");
const TABLE_ROW_CONTEXT = set("tr template html");
const CURSORY = set("dd dt li option optgroup p rb rp rt rtc");
const THOROUGH = set("dd dt li option optgroup p rb rp rt rtc caption colgroup tbody td tfoot th thead tr");
const HEADINGS = set("h1 h2 h3 h4 h5 h6");
const SPECIAL = set(
	"address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input isindex li link listing main marquee menu meta nav noembed noframes noscript object ol p param plaintext pre script section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp",
);
const BODY_END_OK = set("dd dt li optgroup option p rp rt tbody td tfoot th thead tr body html");
const TABLE_OUTER = set("table tbody tfoot thead tr");
const BLOCK_START = set(
	"address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main nav ol p search section summary ul menu",
);
const BLOCK_END = set(
	"address article aside blockquote button center details dialog dir div dl fieldset figcaption figure footer header hgroup listing main menu nav ol pre search section select summary ul",
);
const FORMATTING = set("b big code em font i s small strike strong tt u");
const FORMATTING_END = set("a b big code em font i nobr s small strike strong tt u");
const IN_HEAD_FROM_BODY = set("base basefont bgsound link meta noframes script style template title");
const FOREIGN_BREAKOUT = set(
	"b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var",
);
const SVG_TAG_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
	"altGlyph altGlyphDef altGlyphItem animateColor animateMotion animateTransform clipPath feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence foreignObject glyphRef linearGradient radialGradient textPath"
		.split(" ")
		.map((n) => [n.toLowerCase(), n]),
);

const isHtml = (e: El, names: ReadonlySet<string>) => e.ns === HTML && names.has(e.name);
const named = (e: El, name: string) => e.ns === HTML && e.name === name;
const mathmlTextIntegration = (e: El) => e.ns === MATHML && ["mi", "mo", "mn", "ms", "mtext"].includes(e.name);
const svgHtmlIntegration = (e: El) => e.ns === SVG && ["foreignObject", "desc", "title"].includes(e.name);
const defaultScope = (e: El) => isHtml(e, HTML_DEFAULT_SCOPE) || mathmlTextIntegration(e) || svgHtmlIntegration(e);
const listItemScope = (e: El) => defaultScope(e) || isHtml(e, set("ol ul"));
const buttonScope = (e: El) => defaultScope(e) || named(e, "button");
const tableScope = (e: El) => isHtml(e, TABLE_SCOPE);

function sameTag(a: FmtTag, b: FmtTag): boolean {
	if (a.name !== b.name || a.attrs.length !== b.attrs.length) return false;
	return a.attrs.every((x) => b.attrs.some((y) => y.name === x.name && y.value === x.value));
}

class Sim {
	readonly context: El = { ns: HTML, name: "body" };
	stack: El[] = [{ ns: HTML, name: "html" }];
	fmt: Fmt[] = [];
	templateModes: Mode[] = [];
	mode: Mode = "InBody";
	orig: Mode | null = null;
	form: El | null = null;
	pending: boolean[] = [];

	current(): El {
		const c = this.stack[this.stack.length - 1];
		if (c === undefined) throw new Error("no current element");
		return c;
	}
	adjustedCurrent(): El {
		return this.stack.length === 1 ? this.context : this.current();
	}
	push(e: El): El {
		this.stack.push(e);
		return e;
	}
	pushHtml(name: string): El {
		return this.push({ ns: HTML, name });
	}
	pop(): El {
		const e = this.stack.pop();
		if (e === undefined) throw new Error("no current element");
		return e;
	}
	inScope(scope: (e: El) => boolean, pred: (e: El) => boolean): boolean {
		for (let i = this.stack.length - 1; i >= 0; i--) {
			const e = this.stack[i] as El;
			if (pred(e)) return true;
			if (scope(e)) return false;
		}
		return false;
	}
	inScopeNamed(scope: (e: El) => boolean, name: string): boolean {
		return this.inScope(scope, (e) => named(e, name));
	}
	inTemplate(): boolean {
		return this.stack.some((e) => named(e, "template"));
	}
	currentNamed(name: string): boolean {
		return named(this.current(), name);
	}
	generateImplied(names: ReadonlySet<string>, except?: string): void {
		for (;;) {
			const e = this.stack[this.stack.length - 1];
			if (e === undefined || e.ns !== HTML || !names.has(e.name) || e.name === except) return;
			this.pop();
		}
	}
	popUntil(pred: (e: El) => boolean): number {
		let n = 0;
		for (;;) {
			n++;
			const e = this.stack.pop();
			if (e === undefined || pred(e)) return n;
		}
	}
	popUntilNamed(name: string): number {
		return this.popUntil((e) => named(e, name));
	}
	popUntilCurrent(names: ReadonlySet<string>): void {
		while (!isHtml(this.current(), names)) this.stack.pop();
	}
	expectToClose(name: string): void {
		if (this.popUntilNamed(name) !== 1) err();
	}
	closeP(): void {
		this.generateImplied(CURSORY, "p");
		this.expectToClose("p");
	}
	closePInButtonScope(): void {
		if (this.inScopeNamed(buttonScope, "p")) this.closeP();
	}
	clearToMarker(): void {
		for (;;) {
			const e = this.fmt.pop();
			if (e === undefined || e.marker) return;
		}
	}
	isMarkerOrOpen(entry: Fmt): boolean {
		return entry.marker || this.stack.includes(entry.el);
	}
	reconstruct(): void {
		const last = this.fmt[this.fmt.length - 1];
		if (last === undefined || this.isMarkerOrOpen(last)) return;
		let i = this.fmt.length - 1;
		for (;;) {
			if (i === 0) break;
			i--;
			if (this.isMarkerOrOpen(this.fmt[i] as Fmt)) {
				i++;
				break;
			}
		}
		for (;;) {
			const entry = this.fmt[i] as Fmt;
			if (entry.marker) throw new Error("marker during reconstruction");
			const el = this.pushHtml(entry.tag.name);
			this.fmt[i] = { marker: false, el, tag: entry.tag };
			if (i === this.fmt.length - 1) break;
			i++;
		}
	}
	afterMarker(): { i: number; el: El; tag: FmtTag }[] {
		const out: { i: number; el: El; tag: FmtTag }[] = [];
		for (let i = this.fmt.length - 1; i >= 0; i--) {
			const e = this.fmt[i] as Fmt;
			if (e.marker) break;
			out.push({ i, el: e.el, tag: e.tag });
		}
		return out;
	}
	createFormatting(tag: FmtTag): void {
		let first: number | undefined;
		let matches = 0;
		for (const e of this.afterMarker()) {
			if (sameTag(tag, e.tag)) {
				first = e.i;
				matches++;
			}
		}
		if (matches >= 3 && first !== undefined) this.fmt.splice(first, 1);
		const el = this.pushHtml(tag.name);
		this.fmt.push({ marker: false, el, tag });
	}
	resetMode(): Mode {
		for (let i = this.stack.length - 1; i >= 0; i--) {
			const last = i === 0;
			const node = last ? this.context : (this.stack[i] as El);
			if (node.ns !== HTML) continue;
			switch (node.name) {
				case "td":
				case "th":
					if (!last) return "InCell";
					break;
				case "tr":
					return "InRow";
				case "tbody":
				case "thead":
				case "tfoot":
					return "InTableBody";
				case "caption":
					return "InCaption";
				case "colgroup":
					return "InColumnGroup";
				case "table":
					return "InTable";
				case "template": {
					const m = this.templateModes[this.templateModes.length - 1];
					if (m === undefined) throw new Error("template mode missing");
					return m;
				}
				case "head":
					if (!last) return "InHead";
					break;
				case "body":
					return "InBody";
				case "frameset":
				case "html":
					// Unreachable for a body-context fragment.
					throw new Error(`unsupported insertion mode for ${node.name}`);
			}
		}
		return "InBody";
	}
	toText(name: string): Result {
		this.pushHtml(name);
		this.orig = this.mode;
		this.mode = "Text";
		return DONE;
	}

	/** html5ever `adoption_agency`, error-free paths only. */
	adoption(subject: string): void {
		if (this.currentNamed(subject) && !this.fmt.some((f) => !f.marker && f.el === this.current())) {
			this.pop();
			return;
		}
		const entry = this.afterMarker().find((e) => e.tag.name === subject);
		if (entry === undefined) {
			this.endTagInBody(subject);
			return;
		}
		const index = this.stack.lastIndexOf(entry.el);
		if (index < 0) err();
		if (!this.inScope(defaultScope, (e) => e === entry.el)) err();
		if (this.current() !== entry.el) err();
		// The formatting element is the current node, so no special element follows it: step 10.
		this.stack.length = index;
		this.fmt.splice(entry.i, 1);
	}

	endTagInBody(name: string): void {
		let match = -1;
		for (let i = this.stack.length - 1; i >= 0; i--) {
			const e = this.stack[i] as El;
			if (named(e, name)) {
				match = i;
				break;
			}
			if (isHtml(e, SPECIAL)) err();
		}
		if (match < 0) err();
		this.generateImplied(CURSORY, name);
		if (match !== this.stack.length - 1) err();
		this.stack.length = match;
	}

	checkBodyEnd(): void {
		for (const e of this.stack) if (!isHtml(e, BODY_END_OK)) err();
	}

	isForeign(tok: SimToken): boolean {
		if (tok.t === "eof" || this.stack.length === 0) return false;
		const cur = this.adjustedCurrent();
		if (cur.ns === HTML) return false;
		const chars = tok.t === "chars" || tok.t === "null";
		if (mathmlTextIntegration(cur)) {
			if (chars) return false;
			if (tok.t === "start" && tok.name !== "mglyph" && tok.name !== "malignmark") return false;
		}
		if (svgHtmlIntegration(cur) && (chars || tok.t === "start")) return false;
		if (cur.ns === MATHML && cur.name === "annotation-xml") {
			if (tok.t === "start" && tok.name === "svg") return false;
			// scraper keeps the TreeSink default: no annotation-xml integration points.
			if (chars || tok.t === "start") return true;
		}
		return true;
	}

	process(token: SimToken): void {
		if (token.t === "doctype") err();
		let tok: SimToken = token;
		for (;;) {
			const needsAck = tok.t === "start" && tok.selfClosing;
			const r: Result = this.isForeign(tok) ? this.stepForeign(tok) : this.step(this.mode, tok);
			if (r.k === "done") {
				if (needsAck) err();
				return;
			}
			if (r.k === "ack") return;
			this.mode = r.mode;
			tok = r.tok;
		}
	}

	stepForeign(tok: SimToken): Result {
		switch (tok.t) {
			case "null":
				return err();
			case "chars":
			case "comment":
				return DONE;
			case "start": {
				if (FOREIGN_BREAKOUT.has(tok.name)) err();
				if (tok.name === "font" && tok.attrs.some((a) => a.name === "color" || a.name === "face" || a.name === "size")) err();
				const ns = this.adjustedCurrent().ns;
				const name = ns === SVG ? (SVG_TAG_NAMES[tok.name] ?? tok.name) : tok.name;
				if (tok.selfClosing) return ACK;
				this.push({ ns, name });
				return DONE;
			}
			case "end": {
				if (tok.name === "br" || tok.name === "p") err();
				const idx = this.stack.length - 1;
				if (idx === 0) return DONE;
				const top = this.stack[idx] as El;
				if (top.name.toLowerCase() !== tok.name.toLowerCase()) err();
				this.stack.length = idx;
				return DONE;
			}
			default:
				throw new Error("impossible case in foreign content");
		}
	}

	step(mode: Mode, tok: SimToken): Result {
		switch (mode) {
			case "InBody":
				return this.inBody(tok);
			case "Text":
				if (tok.t === "chars") return DONE;
				if (tok.t === "eof") err();
				if (tok.t === "end") {
					this.pop();
					this.mode = this.orig ?? "InBody";
					this.orig = null;
					return DONE;
				}
				throw new Error("impossible case in Text mode");
			case "InHead":
				return this.inHead(tok);
			case "InTable":
				return this.inTable(tok);
			case "InTableText":
				if (tok.t === "null") err();
				if (tok.t === "chars") {
					this.pending.push(tok.ws);
					return DONE;
				}
				if (this.pending.some((ws) => !ws)) err();
				this.pending = [];
				return { k: "reprocess", mode: this.orig ?? "InTable", tok };
			case "InCaption":
				return this.inCaption(tok);
			case "InColumnGroup":
				return this.inColumnGroup(tok);
			case "InTableBody":
				return this.inTableBody(tok);
			case "InRow":
				return this.inRow(tok);
			case "InCell":
				return this.inCell(tok);
			case "InTemplate":
				return this.inTemplateMode(tok);
		}
	}

	inHead(tok: SimToken): Result {
		if (tok.t === "start") {
			switch (tok.name) {
				case "base":
				case "basefont":
				case "bgsound":
				case "link":
				case "meta":
					return ACK;
				case "title":
				case "noframes":
				case "style":
				case "script":
					return this.toText(tok.name);
				case "template":
					this.fmt.push({ marker: true });
					this.mode = "InTemplate";
					this.templateModes.push("InTemplate");
					this.pushHtml("template");
					return DONE;
			}
		}
		if (tok.t === "end" && tok.name === "template") {
			if (!this.inTemplate()) err();
			this.generateImplied(THOROUGH);
			this.expectToClose("template");
			this.clearToMarker();
			this.templateModes.pop();
			this.mode = this.resetMode();
			return DONE;
		}
		throw new Error("unsupported token in head");
	}

	inBody(tok: SimToken): Result {
		switch (tok.t) {
			case "null":
				return err();
			case "chars":
				this.reconstruct();
				return DONE;
			case "comment":
				return DONE;
			case "doctype":
				return err();
			case "eof":
				if (this.templateModes.length > 0) return this.step("InTemplate", tok);
				this.checkBodyEnd();
				return DONE;
			case "start":
				return this.startInBody(tok);
			case "end":
				return this.endInBody(tok.name);
		}
	}

	startInBody(tok: Extract<SimToken, { t: "start" }>): Result {
		const name = tok.name;
		if (name === "html" || name === "body" || name === "frameset" || name === "image") err();
		if (IN_HEAD_FROM_BODY.has(name)) return this.step("InHead", tok);
		if (BLOCK_START.has(name)) {
			this.closePInButtonScope();
			this.pushHtml(name);
			return DONE;
		}
		if (HEADINGS.has(name)) {
			this.closePInButtonScope();
			if (isHtml(this.current(), HEADINGS)) err();
			this.pushHtml(name);
			return DONE;
		}
		switch (name) {
			case "pre":
			case "listing":
			case "plaintext":
				this.closePInButtonScope();
				this.pushHtml(name);
				return DONE;
			case "form": {
				if (this.form !== null && !this.inTemplate()) err();
				this.closePInButtonScope();
				const el = this.pushHtml(name);
				if (!this.inTemplate()) this.form = el;
				return DONE;
			}
			case "li":
			case "dd":
			case "dt": {
				const list = name === "li";
				let close: string | undefined;
				for (let i = this.stack.length - 1; i >= 0; i--) {
					const e = this.stack[i] as El;
					if (list ? named(e, "li") : named(e, "dd") || named(e, "dt")) {
						close = e.name;
						break;
					}
					if (isHtml(e, SPECIAL) && !["address", "div", "p"].includes(e.name)) break;
				}
				if (close !== undefined) {
					this.generateImplied(CURSORY, close);
					this.expectToClose(close);
				}
				this.closePInButtonScope();
				this.pushHtml(name);
				return DONE;
			}
			case "button":
				if (this.inScopeNamed(defaultScope, "button")) err();
				this.reconstruct();
				this.pushHtml(name);
				return DONE;
			case "a":
				if (this.afterMarker().some((e) => named(e.el, "a"))) err();
				this.reconstruct();
				this.createFormatting({ name, attrs: tok.attrs });
				return DONE;
			case "nobr":
				this.reconstruct();
				if (this.inScopeNamed(defaultScope, "nobr")) err();
				this.createFormatting({ name, attrs: tok.attrs });
				return DONE;
			case "applet":
			case "marquee":
			case "object":
				this.reconstruct();
				this.pushHtml(name);
				this.fmt.push({ marker: true });
				return DONE;
			case "table":
				this.closePInButtonScope();
				this.pushHtml(name);
				this.mode = "InTable";
				return DONE;
			case "area":
			case "br":
			case "embed":
			case "img":
			case "keygen":
			case "wbr":
				this.reconstruct();
				return ACK;
			case "input":
				if (this.inScopeNamed(defaultScope, "select")) err();
				this.reconstruct();
				return ACK;
			case "param":
			case "source":
			case "track":
				return ACK;
			case "hr":
				this.closePInButtonScope();
				if (this.inScopeNamed(defaultScope, "select")) {
					this.generateImplied(CURSORY);
					if (this.inScopeNamed(defaultScope, "option") || this.inScopeNamed(defaultScope, "optgroup")) err();
				}
				return ACK;
			case "textarea":
			case "iframe":
			case "noembed":
				return this.toText(name);
			case "xmp":
				this.closePInButtonScope();
				this.reconstruct();
				return this.toText(name);
			case "select":
				if (this.inScopeNamed(defaultScope, "select")) err();
				this.reconstruct();
				this.pushHtml(name);
				return DONE;
			case "option":
			case "optgroup":
				if (this.inScopeNamed(defaultScope, "select")) {
					if (name === "option") this.generateImplied(CURSORY, "optgroup");
					else this.generateImplied(CURSORY);
					if (this.inScopeNamed(defaultScope, "option") || (name === "optgroup" && this.inScopeNamed(defaultScope, "optgroup"))) err();
				} else if (this.currentNamed("option")) this.pop();
				this.reconstruct();
				this.pushHtml(name);
				return DONE;
			case "rb":
			case "rtc":
				if (this.inScopeNamed(defaultScope, "ruby")) this.generateImplied(CURSORY);
				if (!this.currentNamed("ruby")) err();
				this.pushHtml(name);
				return DONE;
			case "rp":
			case "rt":
				if (this.inScopeNamed(defaultScope, "ruby")) this.generateImplied(CURSORY, "rtc");
				if (!this.currentNamed("rtc") && !this.currentNamed("ruby")) err();
				this.pushHtml(name);
				return DONE;
			case "math":
			case "svg":
				this.reconstruct();
				if (tok.selfClosing) return ACK;
				this.push({ ns: name === "math" ? MATHML : SVG, name });
				return DONE;
			case "caption":
			case "col":
			case "colgroup":
			case "frame":
			case "head":
			case "tbody":
			case "td":
			case "tfoot":
			case "th":
			case "thead":
			case "tr":
				return err();
			case "noscript":
				return this.toText(name);
		}
		if (FORMATTING.has(name)) {
			this.reconstruct();
			this.createFormatting({ name, attrs: tok.attrs });
			return DONE;
		}
		this.reconstruct();
		this.pushHtml(name);
		return DONE;
	}

	endInBody(name: string): Result {
		if (name === "template") return this.step("InHead", { t: "end", name });
		if (name === "body" || name === "html" || name === "br") err();
		if (BLOCK_END.has(name)) {
			if (!this.inScopeNamed(defaultScope, name)) err();
			this.generateImplied(CURSORY);
			this.expectToClose(name);
			return DONE;
		}
		if (FORMATTING_END.has(name)) {
			this.adoption(name);
			return DONE;
		}
		if (HEADINGS.has(name)) {
			if (!this.inScope(defaultScope, (e) => isHtml(e, HEADINGS))) err();
			this.generateImplied(CURSORY);
			if (!this.currentNamed(name)) err();
			this.popUntil((e) => isHtml(e, HEADINGS));
			return DONE;
		}
		switch (name) {
			case "form":
				if (!this.inTemplate()) {
					const node = this.form;
					this.form = null;
					if (node === null || !this.inScope(defaultScope, (e) => e === node)) err();
					this.generateImplied(CURSORY);
					if (this.current() !== node) err();
					this.stack.splice(this.stack.lastIndexOf(node), 1);
				} else {
					if (!this.inScopeNamed(defaultScope, "form")) err();
					this.generateImplied(CURSORY);
					if (!this.currentNamed("form")) err();
					this.popUntilNamed("form");
				}
				return DONE;
			case "p":
				if (!this.inScopeNamed(buttonScope, "p")) err();
				this.closeP();
				return DONE;
			case "li":
			case "dd":
			case "dt":
				if (!this.inScopeNamed(name === "li" ? listItemScope : defaultScope, name)) err();
				this.generateImplied(CURSORY, name);
				this.expectToClose(name);
				return DONE;
			case "applet":
			case "marquee":
			case "object":
				if (!this.inScopeNamed(defaultScope, name)) err();
				this.generateImplied(CURSORY);
				this.expectToClose(name);
				this.clearToMarker();
				return DONE;
		}
		this.endTagInBody(name);
		return DONE;
	}

	inTable(tok: SimToken): Result {
		switch (tok.t) {
			case "null":
			case "chars":
				if (isHtml(this.current(), TABLE_OUTER)) {
					this.orig = this.mode;
					return { k: "reprocess", mode: "InTableText", tok };
				}
				return err();
			case "comment":
				return DONE;
			case "eof":
				return this.step("InBody", tok);
			case "start":
				switch (tok.name) {
					case "caption":
						this.popUntilCurrent(TABLE_SCOPE);
						this.fmt.push({ marker: true });
						this.pushHtml("caption");
						this.mode = "InCaption";
						return DONE;
					case "colgroup":
						this.popUntilCurrent(TABLE_SCOPE);
						this.pushHtml("colgroup");
						this.mode = "InColumnGroup";
						return DONE;
					case "col":
						this.popUntilCurrent(TABLE_SCOPE);
						this.pushHtml("colgroup");
						return { k: "reprocess", mode: "InColumnGroup", tok };
					case "tbody":
					case "tfoot":
					case "thead":
						this.popUntilCurrent(TABLE_SCOPE);
						this.pushHtml(tok.name);
						this.mode = "InTableBody";
						return DONE;
					case "td":
					case "th":
					case "tr":
						this.popUntilCurrent(TABLE_SCOPE);
						this.pushHtml("tbody");
						return { k: "reprocess", mode: "InTableBody", tok };
					case "style":
					case "script":
					case "template":
						return this.step("InHead", tok);
				}
				return err();
			case "end":
				if (tok.name === "table") {
					if (!this.inScopeNamed(tableScope, "table")) err();
					this.popUntilNamed("table");
					this.mode = this.resetMode();
					return DONE;
				}
				if (tok.name === "template") return this.step("InHead", tok);
				return err();
			default:
				return err();
		}
	}

	inCaption(tok: SimToken): Result {
		const closing =
			(tok.t === "start" && set("caption col colgroup tbody td tfoot th thead tr").has(tok.name)) ||
			(tok.t === "end" && (tok.name === "table" || tok.name === "caption"));
		if (closing) {
			if (!this.inScopeNamed(tableScope, "caption")) err();
			this.generateImplied(CURSORY);
			this.expectToClose("caption");
			this.clearToMarker();
			if (tok.t === "end" && tok.name === "caption") {
				this.mode = "InTable";
				return DONE;
			}
			return { k: "reprocess", mode: "InTable", tok };
		}
		if (tok.t === "end" && set("body col colgroup html tbody td tfoot th thead tr").has(tok.name)) err();
		return this.step("InBody", tok);
	}

	inColumnGroup(tok: SimToken): Result {
		if (tok.t === "chars" && tok.ws) return DONE;
		if (tok.t === "comment") return DONE;
		if (tok.t === "start" && tok.name === "html") return this.step("InBody", tok);
		if (tok.t === "start" && tok.name === "col") return ACK;
		if (tok.t === "end" && tok.name === "colgroup") {
			if (!this.currentNamed("colgroup")) err();
			this.pop();
			this.mode = "InTable";
			return DONE;
		}
		if (tok.t === "end" && tok.name === "col") err();
		if ((tok.t === "start" || tok.t === "end") && tok.name === "template") return this.step("InHead", tok);
		if (tok.t === "eof") return this.step("InBody", tok);
		if (!this.currentNamed("colgroup")) err();
		this.pop();
		return { k: "reprocess", mode: "InTable", tok };
	}

	inTableBody(tok: SimToken): Result {
		if (tok.t === "start" && tok.name === "tr") {
			this.popUntilCurrent(TABLE_BODY_CONTEXT);
			this.pushHtml("tr");
			this.mode = "InRow";
			return DONE;
		}
		if (tok.t === "start" && (tok.name === "th" || tok.name === "td")) err();
		if (tok.t === "end" && set("tbody tfoot thead").has(tok.name)) {
			if (!this.inScopeNamed(tableScope, tok.name)) err();
			this.popUntilCurrent(TABLE_BODY_CONTEXT);
			this.pop();
			this.mode = "InTable";
			return DONE;
		}
		if ((tok.t === "start" && set("caption col colgroup tbody tfoot thead").has(tok.name)) || (tok.t === "end" && tok.name === "table")) {
			if (!this.inScope(tableScope, (e) => isHtml(e, set("table tbody tfoot")))) err();
			this.popUntilCurrent(TABLE_BODY_CONTEXT);
			this.pop();
			return { k: "reprocess", mode: "InTable", tok };
		}
		if (tok.t === "end" && set("body caption col colgroup html td th tr").has(tok.name)) err();
		return this.step("InTable", tok);
	}

	inRow(tok: SimToken): Result {
		if (tok.t === "start" && (tok.name === "th" || tok.name === "td")) {
			this.popUntilCurrent(TABLE_ROW_CONTEXT);
			this.pushHtml(tok.name);
			this.mode = "InCell";
			this.fmt.push({ marker: true });
			return DONE;
		}
		if (tok.t === "end" && tok.name === "tr") {
			if (!this.inScopeNamed(tableScope, "tr")) err();
			this.popUntilCurrent(TABLE_ROW_CONTEXT);
			this.pop();
			this.mode = "InTableBody";
			return DONE;
		}
		if ((tok.t === "start" && set("caption col colgroup tbody tfoot thead tr").has(tok.name)) || (tok.t === "end" && tok.name === "table")) {
			if (!this.inScopeNamed(tableScope, "tr")) err();
			this.popUntilCurrent(TABLE_ROW_CONTEXT);
			this.pop();
			return { k: "reprocess", mode: "InTableBody", tok };
		}
		if (tok.t === "end" && set("tbody tfoot thead").has(tok.name)) {
			if (!this.inScopeNamed(tableScope, tok.name)) err();
			if (!this.inScopeNamed(tableScope, "tr")) return DONE;
			this.popUntilCurrent(TABLE_ROW_CONTEXT);
			this.pop();
			return { k: "reprocess", mode: "InTableBody", tok };
		}
		if (tok.t === "end" && set("body caption col colgroup html td th").has(tok.name)) err();
		return this.step("InTable", tok);
	}

	closeCell(): void {
		this.generateImplied(CURSORY);
		if (this.popUntil((e) => isHtml(e, set("td th"))) !== 1) err();
		this.clearToMarker();
	}

	inCell(tok: SimToken): Result {
		if (tok.t === "end" && (tok.name === "td" || tok.name === "th")) {
			if (!this.inScopeNamed(tableScope, tok.name)) err();
			this.generateImplied(CURSORY);
			this.expectToClose(tok.name);
			this.clearToMarker();
			this.mode = "InRow";
			return DONE;
		}
		if (tok.t === "start" && set("caption col colgroup tbody td tfoot th thead tr").has(tok.name)) {
			if (!this.inScope(tableScope, (e) => isHtml(e, set("td th")))) err();
			this.closeCell();
			return { k: "reprocess", mode: "InRow", tok };
		}
		if (tok.t === "end" && set("body caption col colgroup html").has(tok.name)) err();
		if (tok.t === "end" && set("table tbody tfoot thead tr").has(tok.name)) {
			if (!this.inScopeNamed(tableScope, tok.name)) err();
			this.closeCell();
			return { k: "reprocess", mode: "InRow", tok };
		}
		return this.step("InBody", tok);
	}

	inTemplateMode(tok: SimToken): Result {
		const swap = (m: Mode): Result => {
			this.templateModes.pop();
			this.templateModes.push(m);
			return { k: "reprocess", mode: m, tok };
		};
		switch (tok.t) {
			case "chars":
			case "comment":
				return this.step("InBody", tok);
			case "eof":
				if (!this.inTemplate()) return DONE;
				return err();
			case "start":
				if (IN_HEAD_FROM_BODY.has(tok.name)) return this.step("InHead", tok);
				if (set("caption colgroup tbody tfoot thead").has(tok.name)) return swap("InTable");
				if (tok.name === "col") return swap("InColumnGroup");
				if (tok.name === "tr") return swap("InTableBody");
				if (tok.name === "td" || tok.name === "th") return swap("InRow");
				return swap("InBody");
			case "end":
				if (tok.name === "template") return this.step("InHead", tok);
				return err();
			default:
				return err();
		}
	}
}

/** Feeds tokens; `failed` turns true at html5ever's first tree-construction parse error. */
export class TreeErrorOracle {
	private readonly sim = new Sim();
	failed = false;

	feed(token: SimToken): void {
		if (this.failed) return;
		try {
			this.sim.process(token);
		} catch (e) {
			if (e instanceof ParseErrorFound) this.failed = true;
			else throw e;
		}
	}
}
