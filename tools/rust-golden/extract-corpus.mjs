#!/usr/bin/env node
// One-shot corpus extractor for the golden harness.
//
// Scans tests/**/*.rs and the #[cfg(test)] items of src/**/*.rs for string
// literals that look like HTML, and writes them to tests/goldens/corpus/*.html
// with a provenance index (index.json). It also extracts the (name, a, b) HTML
// pairs of the semantic comparison matrix in tests/moodle_markdown.rs into
// tests/goldens/corpus/pairs.json.
//
// The Rust golden binary only *reads* the corpus; re-run this script only when
// the Rust test sources change (`node tools/rust-golden/extract-corpus.mjs`).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.join(root, "tests/goldens/corpus");

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.name.endsWith(".rs")) acc.push(p);
  }
  return acc;
}

// Minimal Rust lexer: string literals, braces/brackets, #[cfg(test)] markers.
function lex(src) {
  const toks = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  const bump = (to) => {
    for (; i < to; i++) if (src[i] === "\n") line++;
  };
  const unescape = (body) => {
    let out = "";
    for (let k = 0; k < body.length; k++) {
      const c = body[k];
      if (c !== "\\") {
        out += c;
        continue;
      }
      const d = body[++k];
      if (d === "n") out += "\n";
      else if (d === "r") out += "\r";
      else if (d === "t") out += "\t";
      else if (d === "0") out += "\0";
      else if (d === "\\") out += "\\";
      else if (d === '"') out += '"';
      else if (d === "'") out += "'";
      else if (d === "x") {
        out += String.fromCharCode(parseInt(body.slice(k + 1, k + 3), 16));
        k += 2;
      } else if (d === "u") {
        const end = body.indexOf("}", k);
        out += String.fromCodePoint(parseInt(body.slice(k + 2, end).replaceAll("_", ""), 16));
        k = end;
      } else if (d === "\n" || d === "\r") {
        while (k + 1 < body.length && /\s/.test(body[k + 1])) k++;
      } else throw new Error("unknown escape \\" + d);
    }
    return out;
  };
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      const e = src.indexOf("\n", i);
      bump(e < 0 ? n : e);
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth) {
        if (src.startsWith("/*", j)) (depth++, (j += 2));
        else if (src.startsWith("*/", j)) (depth--, (j += 2));
        else j++;
      }
      bump(j);
      continue;
    }
    if (c === "#" && src.startsWith("#[cfg(test)]", i)) {
      toks.push({ t: "cfgtest", pos: i });
      bump(i + 12);
      continue;
    }
    // raw strings: r"..", r#".."#, br#".."#
    const raw = /^b?r(#*)"/.exec(src.slice(i, i + 12));
    if (raw && !/[A-Za-z0-9_]/.test(src[i - 1] ?? " ")) {
      const hashes = raw[1];
      const close = '"' + hashes;
      const bodyStart = i + raw[0].length;
      const end = src.indexOf(close, bodyStart);
      const startLine = line;
      if (!raw[0].startsWith("b")) toks.push({ t: "str", value: src.slice(bodyStart, end), line: startLine, pos: i });
      bump(end + close.length);
      continue;
    }
    if (c === '"' || (c === "b" && src[i + 1] === '"' && !/[A-Za-z0-9_]/.test(src[i - 1] ?? " "))) {
      const isByte = c === "b";
      const bodyStart = i + (isByte ? 2 : 1);
      let j = bodyStart;
      while (src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      const startLine = line;
      if (!isByte) toks.push({ t: "str", value: unescape(src.slice(bodyStart, j)), line: startLine, pos: i });
      bump(j + 1);
      continue;
    }
    if (c === "'") {
      if (src[i + 1] === "\\") {
        let j = i + 2;
        while (src[j] !== "'") j++;
        bump(j + 1);
        continue;
      }
      const cp = src.codePointAt(i + 1);
      const len = cp > 0xffff ? 2 : 1;
      if (src[i + 1 + len] === "'") {
        bump(i + 2 + len);
        continue;
      }
      bump(i + 1); // lifetime
      continue;
    }
    if ("{}[];".includes(c)) toks.push({ t: c, pos: i });
    bump(i + 1);
  }
  return toks;
}

function matching(toks, idx, open, close) {
  let depth = 0;
  for (let k = idx; k < toks.length; k++) {
    if (toks[k].t === open) depth++;
    else if (toks[k].t === close && --depth === 0) return k;
  }
  throw new Error("unbalanced " + open);
}

// Token index ranges that sit inside #[cfg(test)] items.
function testRanges(toks) {
  const ranges = [];
  toks.forEach((tk, idx) => {
    if (tk.t !== "cfgtest") return;
    for (let k = idx + 1; k < toks.length; k++) {
      if (toks[k].t === ";") return void ranges.push([idx, k]);
      if (toks[k].t === "{") return void ranges.push([idx, matching(toks, k, "{", "}")]);
    }
  });
  return ranges;
}

const looksHtml = (s) => /<[A-Za-z!\/][^<]*>/.test(s);
const templated = (s) => /\{[A-Za-z_0-9:?#.]*\}/.test(s);

const found = []; // {path, line, ctx, value}
const files = [...walk(path.join(root, "tests")), ...walk(path.join(root, "src"))];
for (const file of files) {
  const rel = path.relative(root, file).split(path.sep).join("/");
  if (rel === "tests/support/semantic_probe.rs") continue;
  const src = fs.readFileSync(file, "utf8");
  const toks = lex(src);
  const inTests = rel.startsWith("tests/");
  const ranges = inTests ? [[0, toks.length]] : testRanges(toks);
  toks.forEach((tk, idx) => {
    if (tk.t !== "str" || !looksHtml(tk.value)) return;
    if (!ranges.some(([a, b]) => idx >= a && idx <= b)) return;
    found.push({ path: rel, line: tk.line, pos: tk.pos, ctx: inTests ? "integration-test" : "unit-test", value: tk.value });
  });
}

// Deduplicate by content; keep every provenance.
const byContent = new Map();
for (const f of found) {
  if (!byContent.has(f.value)) byContent.set(f.value, []);
  byContent.get(f.value).push(f);
}
const entries = [...byContent.entries()]
  .map(([value, srcs]) => ({ value, srcs: srcs.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.pos - b.pos)) }))
  .sort((a, b) => {
    const x = a.srcs[0];
    const y = b.srcs[0];
    return x.path < y.path ? -1 : x.path > y.path ? 1 : x.pos - y.pos;
  });

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const used = new Set();
const index = [];
for (const e of entries) {
  const first = e.srcs[0];
  const stem = path.basename(first.path, ".rs");
  let name = `${stem}-L${String(first.line).padStart(4, "0")}`;
  for (let k = 2; used.has(name); k++) name = `${stem}-L${String(first.line).padStart(4, "0")}-${k}`;
  used.add(name);
  fs.writeFileSync(path.join(outDir, name + ".html"), e.value);
  index.push({
    file: name + ".html",
    bytes: Buffer.byteLength(e.value),
    templated: templated(e.value),
    provenance: e.srcs.map((s) => ({ path: s.path, line: s.line, context: s.ctx })),
  });
}

// Comparison-matrix pairs from tests/moodle_markdown.rs.
const mdPath = "tests/moodle_markdown.rs";
const mdSrc = fs.readFileSync(path.join(root, mdPath), "utf8");
const mdToks = lex(mdSrc);
const pairs = [];
function collectTriples(startMarker, label) {
  const at = mdSrc.indexOf(startMarker);
  if (at < 0) throw new Error("marker missing: " + startMarker);
  const eq = mdSrc.indexOf("= &[", at);
  const from = mdSrc.indexOf("in [", at);
  const listAt = eq >= 0 && (from < 0 || eq < from) ? eq + 3 : from + 3;
  const open = mdToks.findIndex((t) => t.t === "[" && t.pos >= listAt);
  const close = matching(mdToks, open, "[", "]");
  const strs = mdToks.slice(open, close).filter((t) => t.t === "str");
  if (strs.length % 3 !== 0) throw new Error(label + ": string count not a multiple of 3");
  for (let k = 0; k < strs.length; k += 3) {
    pairs.push({ group: label, name: strs[k].value, a: strs[k + 1].value, b: strs[k + 2].value, line: strs[k].line });
  }
}
collectTriples("for (name, a, b) in [\n        (\n            \"same-display authored anchor order\"", "same-display");
collectTriples("let pairs: &[(&str, &str, &str, ContentComparison)]", "matrix");
collectTriples("for (name, a, b) in [\n        (\n            \"legacy code language\"", "legacy-loss");
for (const p of pairs) p.source = mdPath + ":" + p.line;
fs.writeFileSync(
  path.join(outDir, "pairs.json"),
  JSON.stringify(pairs.map(({ line, ...rest }) => rest), null, 2) + "\n",
);
fs.writeFileSync(path.join(outDir, "index.json"), JSON.stringify(index, null, 2) + "\n");
console.log(`corpus: ${index.length} unique HTML literals (from ${found.length} occurrences), ${pairs.length} pairs`);
