// Phase 3 parse differential: turndown re-parses the sanitised HTML with domino (`<x-turndown>` wrapper,
// document mode), the port parses with parse5. Both must build the same tree over the golden corpus, the
// fixtures and a malformed-input corpus.
//
// Engine decision: turndown matched 188/197 fragment goldens; the 9 misses were htmd walker semantics
// (anchor block content, empty list items, inline-code whitespace, fence length), not parser
// disagreements, so the port uses the htmd walker over the parse5 tree (src/import/htmd.ts) and
// turndown is not used at runtime. This test keeps the parser half of that decision checked.

import { createRequire } from "node:module";
import { type DefaultTreeAdapterMap, parse } from "parse5";
import { expect, it } from "vitest";
import { sanitize } from "../src/import/markdown";
import { loadInputs } from "./import-golden-support";

interface DomNode {
	nodeType: number;
	localName?: string;
	namespaceURI?: string | null;
	data?: string;
	attributes?: { length: number; [i: number]: { name: string; value: string } };
	childNodes: { length: number; [i: number]: DomNode };
}
interface Domino {
	createDocument(html: string): { getElementById(id: string): DomNode | null };
}
const domino = createRequire(createRequire(import.meta.url).resolve("turndown"))("@mixmark-io/domino") as Domino;

type Tree = string | { name: string; ns: string; attrs: string[]; children: Tree[] };
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function fromDomino(n: DomNode): Tree | undefined {
	if (n.nodeType === 3) return `#text:${n.data ?? ""}`;
	if (n.nodeType === 8) return `#comment:${n.data ?? ""}`;
	if (n.nodeType !== 1) return undefined;
	const attrs: string[] = [];
	for (let i = 0; i < (n.attributes?.length ?? 0); i++) {
		const a = n.attributes?.[i] as { name: string; value: string };
		attrs.push(`${a.name}=${a.value}`);
	}
	const children: Tree[] = [];
	for (let i = 0; i < n.childNodes.length; i++) {
		const c = fromDomino(n.childNodes[i] as DomNode);
		if (c !== undefined) children.push(c);
	}
	return { name: n.localName ?? "", ns: n.namespaceURI ?? "", attrs: attrs.sort(byName), children };
}

type P5 = DefaultTreeAdapterMap["node"];
function fromParse5(n: P5): Tree | undefined {
	if (n.nodeName === "#text") return `#text:${(n as DefaultTreeAdapterMap["textNode"]).value}`;
	if (n.nodeName === "#comment") return `#comment:${(n as DefaultTreeAdapterMap["commentNode"]).data}`;
	if (!("tagName" in n)) return undefined;
	const el = n as DefaultTreeAdapterMap["element"];
	const children = el.childNodes.map(fromParse5).filter((c): c is Tree => c !== undefined);
	return { name: el.tagName, ns: el.namespaceURI, attrs: el.attrs.map((a) => `${a.name}=${a.value}`).sort(byName), children };
}
function findById(n: P5, id: string): P5 | undefined {
	if ("attrs" in n && n.attrs.some((a) => a.name === "id" && a.value === id)) return n;
	for (const c of "childNodes" in n ? (n.childNodes as P5[]) : []) {
		const f = findById(c, id);
		if (f !== undefined) return f;
	}
	return undefined;
}

const MALFORMED = [
	"<p>unclosed",
	"<div><p>a<div>b</p></div>",
	"<b><p>x</b>y</p>",
	"<a href='https://x.example/1'>a<a href='https://x.example/2'>b</a>",
	"<i><b>x</i>y</b>",
	"<ul><li>a<li>b<ol><li>c</ul>d",
	"<li>orphan</li><dd>term",
	"<table>stray<tr><td>a</td>text</tr></table>",
	"<table><caption>c</caption><colgroup><col></colgroup><tr><th>h<td>d</table>",
	"<table><tr><td><table><tr><td>nested</table></td></tr></table>",
	"<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody><tfoot><tr><td>c</td></tr></tfoot></table>",
	"<pre>\nfirst\n\nsecond</pre><pre><code>```x</code></pre>",
	"<h1>a<h2>b</h1>c</h2>",
	"<p><h3>heading in p</h3></p>",
	"<blockquote><p>q<blockquote>deeper",
	"<em><div>block in inline</div></em>",
	"x &amp; y &lt; z &gt; w &quot; &#x27; &nbsp; &copy &unknown;",
	"<!-- c --><p>a<!-- d -->b</p><!DOCTYPE html>",
	"<br/><hr/><p/>x</p></br></p>",
	"<div>1. first</div><div>2. second</div><div>4. skipped</div>text<div>3. after</div>",
	"<div>12345678901234567890. huge</div><ol start='4294967296'><li>x</ol>",
	"<del>gone<ins>new</ins></del><code>a  b</code><strong></strong>",
	"<svg><p>breakout</p></svg><math><mi>x</mi></math>",
	"<img src='https://x.example/a.png' alt='a\"b'><img src='javascript:x'>",
	"<a href='https://x.example/(a)'>parens</a><a href='https://x.example/a b'>space</a>",
	"<select><option>a<div>x</div></select><textarea><p>raw</p></textarea>",
	"<template><p>t</p></template><noscript><p>n</p></noscript>",
	"<table><tr><td>a<p>b</td><td>c</table>trailing",
	"\u00a0\u2003 leading unicode spaces <p>\t\n</p>",
];

it("turndown's domino and parse5 build the same tree for sanitised HTML", () => {
	const inputs = [...loadInputs().map((i) => i.html), ...MALFORMED];
	const bases = ["https://moodle.vut.cz/course/view.php?id=302503", "https://moodle.vut.cz/mod/page/view.php?id=712826"];
	const divergences: string[] = [];
	let compared = 0;
	for (const html of inputs) {
		for (const base of bases) {
			const safe = sanitize(html, base, "IAL.md", new Map());
			const wrapped = `<x-turndown id="turndown-root">${safe}</x-turndown>`;
			const d = domino.createDocument(wrapped).getElementById("turndown-root");
			const p = findById(parse(wrapped) as P5, "turndown-root");
			const a = d === null ? undefined : fromDomino(d);
			const b = p === undefined ? undefined : fromParse5(p);
			compared++;
			if (JSON.stringify(a) !== JSON.stringify(b)) divergences.push(JSON.stringify(safe).slice(0, 200));
		}
	}
	expect(compared).toBe(2 * (197 + MALFORMED.length));
	expect(divergences).toEqual([]);
});
