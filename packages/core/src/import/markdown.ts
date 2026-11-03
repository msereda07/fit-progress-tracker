// Port of `src/import/markdown.rs`: the HTML sanitiser, Markdown renderers, note-link cycles and
// local file resolution. Renderer errors are thrown as `Error(message)` (Rust `Err(String)`).

import * as fs from "node:fs";
import { relativeFile } from "../storage/discovery";
import type { TomlDocument } from "../toml/document";
import { ioMessage, rustJoin, safePath } from "../storage/workspace";
import { attr, classes, type DNode, parseHtmlFragment, select } from "./dom";
import { convert, htmlToMarkdown } from "./htmd";
import type { Activity, Course, Diagnostic, FileReference, LinkMap, Section } from "./model";
import { byteCompare, hasControl, isAsciiDigits, lastSegment, parseU32, parseUsize, sortedKeys, splitOnce, trim, trimEnd, trimStart } from "../shared/text";
import {
	cleanUrl,
	decodeSegment,
	encodeSegment,
	fragmentOf,
	originOf,
	parseUrl,
	pathFileName,
	pathOf,
	queryPairs,
	relativeLink,
	setPairs,
	urlKey,
} from "../shared/url";

export { relativeLink } from "../shared/url";

export function escapeHtml(s: string): string {
	return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function knownFragment(url: URL): string | null {
	const fragment = fragmentOf(url);
	if (url.pathname === "/course/section.php" && fragment === null) {
		const id = queryPairs(url).find(([k]) => k === "id");
		return id === undefined ? null : `section-${id[1]}`;
	}
	if (fragment === null) return null;
	for (const prefix of ["module-", "cm-", "section-", "sectionid-"]) {
		if (!fragment.startsWith(prefix)) continue;
		const n = fragment.slice(prefix.length);
		if (n !== "" && isAsciiDigits(n)) {
			const moduleId = queryPairs(url).find(([k]) => k === "id")?.[1];
			if (!url.pathname.startsWith("/mod/") || prefix.startsWith("section") || moduleId !== n) return null;
			return `${prefix.startsWith("section") ? "section" : "cm"}-${n}`;
		}
	}
	return null;
}

function link(url: string, note: string, links: LinkMap): string {
	const parsed = parseUrl(url);
	if (parsed === undefined) throw new Error("relative URL without a base");
	const path = links.get(urlKey(url));
	if (path !== undefined) {
		const known = knownFragment(parsed);
		if (fragmentOf(parsed) !== null && known === null) return url;
		return relativeLink(note, path, known);
	}
	return url;
}

const U64 = 1n << 64n;

function numbered(el: DNode): bigint | undefined {
	if (el.kind !== "element" || el.name !== "div") return undefined;
	const first = el.children.find((n) => !(n.kind === "text" && trim(n.data) === ""));
	if (first === undefined || first.kind !== "text") return undefined;
	const split = splitOnce(trimStart(first.data), ".");
	if (split === undefined) return undefined;
	const [n] = split;
	if (n === "" || !isAsciiDigits(n)) return undefined;
	return parseUsize(n);
}

function children(el: DNode, base: string, note: string, links: LinkMap): string {
	let out = "";
	let inList = false;
	let next = 0n;
	for (const node of el.children) {
		if (node.kind === "element") {
			const n = numbered(node);
			if (n !== undefined) {
				if (!inList || n !== next) {
					if (inList) out += "</ol>";
					out += `<ol start='${n}'>`;
					inList = true;
				}
				const body = children(node, base, note, links);
				const prefix = `${n}.`;
				const t = trimStart(body);
				out += `<li>${trimStart(t.startsWith(prefix) ? t.slice(prefix.length) : body)}</li>`;
				next = (n + 1n) % U64;
				continue;
			}
			if (inList) {
				out += "</ol>";
				inList = false;
			}
			out += element(node, base, note, links);
		} else if (node.kind === "text") {
			if (inList && trim(node.data) === "") continue;
			if (inList) {
				out += "</ol>";
				inList = false;
			}
			out += escapeHtml(node.data);
		}
	}
	if (inList) out += "</ol>";
	return out;
}

const DROPPED = new Set(["script", "style", "nav", "form", "button", "input", "select", "textarea", "svg", "noscript"]);
const CHROME = new Set(["sr-only", "accesshide", "activityicon", "icon"]);
const KEPT = new Set(
	"p div h1 h2 h3 h4 h5 h6 em i strong b code pre blockquote ul ol li table thead tbody tr td th br hr del".split(" "),
);

function element(el: DNode, base: string, note: string, links: LinkMap): string {
	const tag = el.name;
	if (DROPPED.has(tag) || classes(el).some((c) => CHROME.has(c))) return "";
	if (tag === "iframe") {
		const src = attr(el, "src");
		const clean = src === undefined ? undefined : cleanUrl(base, src);
		const u = clean === undefined ? undefined : parseUrl(clean);
		if (u === undefined) return "";
		if (u.hostname === "www.youtube.com" && u.pathname === "/embed/videoseries") {
			const list = queryPairs(u).find(([k]) => k === "list");
			if (list !== undefined) {
				const p = new URL("https://www.youtube.com/playlist");
				setPairs(p, [["list", list[1]]]);
				return `<a href='${escapeHtml(p.href)}'>${escapeHtml(attr(el, "title") ?? "YouTube playlist")}</a>`;
			}
		}
		return "";
	}
	if (tag === "a") {
		const body = children(el, base, note, links);
		const href = attr(el, "href");
		const url = href === undefined ? undefined : cleanUrl(base, href);
		if (url === undefined) return href !== undefined ? "" : body;
		return `<a href="${escapeHtml(link(url, note, links))}">${body}</a>`;
	}
	if (tag === "img") {
		const src = attr(el, "src");
		if (src?.includes("theme/image.php")) return "";
		const url = src === undefined ? undefined : cleanUrl(base, src);
		if (url === undefined) return "";
		return `<img src="${escapeHtml(link(url, note, links))}" alt="${escapeHtml(attr(el, "alt") ?? "")}">`;
	}
	const body = children(el, base, note, links);
	if (!KEPT.has(tag)) return body;
	let a = "";
	if (tag === "ol") {
		const start = attr(el, "start");
		const n = start === undefined ? undefined : parseU32(start);
		if (n !== undefined) a = ` start='${n}'`;
	}
	return `<${tag}${a}>${body}</${tag}>`;
}

/** The sanitised HTML that `fragment` converts (exposed for the parse differential). */
export function sanitize(html: string, baseUrl: string, notePath: string, links: LinkMap): string {
	return children(parseHtmlFragment(html).root, baseUrl, notePath, links);
}

/**
 * At most one empty line in a row. Whitespace-only lines are kept: htmd writes `<br>` as a `"  "` hard-break line,
 * which is content, not spacing. Fenced code blocks (``` or ~~~, indented up to 3 spaces) are kept byte for byte.
 */
export function collapseBlankLines(markdown: string): string {
	const out: string[] = [];
	let fence: string | null = null;
	let blank = false;
	for (const line of markdown.split("\n")) {
		const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence !== null) {
			out.push(line);
			if (open !== undefined && open[0] === fence[0] && open.length >= fence.length && trim(line.slice(line.indexOf(open) + open.length)) === "") fence = null;
			continue;
		}
		if (open !== undefined) fence = open;
		if (line === "") {
			if (!blank) out.push("");
			blank = true;
			continue;
		}
		blank = false;
		out.push(line);
	}
	return out.join("\n");
}

export function fragment(html: string, baseUrl: string, notePath: string, links: LinkMap): string {
	return collapseBlankLines(htmlToMarkdown(sanitize(html, baseUrl, notePath, links), { olNumberSpacing: 1, ulBulletSpacing: 1, bullet: "-" }));
}

function heading(label: string, url: string, note: string, links: LinkMap, level: number): string {
	return `${"#".repeat(level)} [${convert(escapeHtml(label))}](${link(url, note, links)})\n\n`;
}

export function renderCourse(course: Course, notePath: string, links: LinkMap): string {
	return renderCourseWithHubs(course, notePath, links, new Map());
}

/** `hubs` maps a section source ID to the subject-relative path of its section-hub note. */
export function renderCourseWithHubs(course: Course, notePath: string, links: LinkMap, hubs: ReadonlyMap<string, string>): string {
	let out = `# ${convert(escapeHtml(course.title))}\n\n`;
	for (const s of course.sections) {
		out += `<a id="section-${lastSegment(s.source.id)}"></a>\n\n## ${convert(escapeHtml(s.title))}\n\n`;
		const hub = hubs.get(s.source.id);
		if (hub !== undefined) out += `Section hub: [${convert(escapeHtml(s.title))}](${relativeLink(notePath, hub, null)})\n\n`;
		out += fragment(s.summary_html, s.source.url, notePath, links);
		out += "\n\n";
		for (const a of s.activities) {
			out += `<a id="cm-${lastSegment(a.source.id)}"></a>\n\n`;
			if (a.kind === "label") {
				out += fragment(a.inline_html, a.source.url, notePath, links);
				out += "\n\n";
				continue;
			}
			out += heading(a.title, a.source.url, notePath, links, 3);
			out += fragment(a.inline_html, a.source.url, notePath, links);
			out += "\n\n";
		}
	}
	return `${trimEnd(collapseBlankLines(out))}\n`;
}

export function renderActivity(activity: Activity, notePath: string, links: LinkMap): string {
	let out = `<a id="cm-${lastSegment(activity.source.id)}"></a>\n\n# ${convert(escapeHtml(activity.title))}\n\n`;
	out += fragment(activity.detail_html ?? activity.inline_html, activity.source.url, notePath, links);
	return `${trimEnd(collapseBlankLines(out))}\n`;
}

function hubFiles(files: readonly FileReference[], indent: string, hubPath: string, links: LinkMap, seen: Set<string>): [string, boolean] {
	let out = "";
	let any = false;
	for (const f of files) {
		const path = links.get(urlKey(f.source.url));
		if (path === undefined || seen.has(path)) continue;
		seen.add(path);
		const label = pathFileName(path) ?? f.label;
		out += `${indent}- [${convert(escapeHtml(label))}](${relativeLink(hubPath, path, null)})\n`;
		any = true;
	}
	return [out, any];
}

/** Section-hub note: course backlink, the section's materials in source order, and a user area. */
export function renderSectionHub(course: Course, section: Section, hubPath: string, rootPath: string, links: LinkMap): string {
	const text = (s: string) => convert(escapeHtml(s));
	let out = `# ${text(section.title)}\n\nCourse: [${text(course.title)}](${relativeLink(hubPath, rootPath, null)})\n\n## Linked materials\n\n`;
	const seen = new Set<string>();
	const [direct, anyDirect] = hubFiles(course.direct_files.get(section.source.id) ?? [], "", hubPath, links, seen);
	out += direct;
	let listed = anyDirect;
	for (const a of section.activities) {
		if (a.kind === "label") continue;
		const note = a.kind === "resource" ? undefined : links.get(urlKey(a.source.url));
		const [files, hasFiles] = hubFiles(a.files, "  ", hubPath, links, seen);
		if (note === undefined && !hasFiles) continue;
		out += note !== undefined ? `- [${text(a.title)}](${relativeLink(hubPath, note, null)})\n` : `- ${text(a.title)}\n`;
		out += files;
		listed = true;
	}
	if (!listed) out += "No materials were imported for this section.\n";
	out += "\n## Moje poznámky\n";
	return collapseBlankLines(out);
}

export function noteAliases(course: Course): Map<string, string> {
	const root = urlKey(course.source.url);
	const aliases = new Map([[root, root]]);
	for (const s of course.sections) {
		aliases.set(urlKey(s.source.url), root);
		for (const a of s.activities) {
			if (a.detail_html !== null && a.kind !== "resource") aliases.set(urlKey(a.source.url), urlKey(a.source.url));
		}
	}
	return aliases;
}

export function noteDependencies(course: Course): Map<string, Set<string>> {
	const aliases = noteAliases(course);
	const root = urlKey(course.source.url);
	const graph = new Map<string, Set<string>>();
	const contents: [string, string, string][] = [[root, course.source.url, ""]];
	const first = contents[0] as [string, string, string];
	for (const s of course.sections) {
		first[2] += s.summary_html;
		for (const a of s.activities) {
			first[2] += a.inline_html;
			if (a.detail_html !== null) {
				if (a.kind === "resource") continue;
				first[2] += `<a href="${escapeHtml(a.source.url)}"></a>`;
				contents.push([urlKey(a.source.url), a.source.url, a.detail_html]);
			}
		}
	}
	for (const [consumer, base, content] of contents) {
		const edges = new Set<string>();
		const { doc } = parseHtmlFragment(content);
		for (const a of select(doc, "a[href]")) {
			const url = cleanUrl(base, attr(a, "href") ?? "");
			if (url === undefined) continue;
			const p = parseUrl(url) as URL;
			if (fragmentOf(p) !== null && knownFragment(p) === null) continue;
			const target = aliases.get(urlKey(url));
			if (target !== undefined) edges.add(target);
		}
		graph.set(consumer, edges);
	}
	return graph;
}

/** Cyclic note links stay online: blocked link keys per consumer note, and one diagnostic per cyclic edge. */
export function cycleSourceLinks(course: Course): { blocked: Map<string, Set<string>>; diagnostics: Diagnostic[] } {
	const graph = noteDependencies(course);
	const aliases = noteAliases(course);
	const blocked = new Map<string, Set<string>>();
	const diagnostics: Diagnostic[] = [];
	const reachable = (from: string, to: string) => {
		const stack = [from];
		const seen = new Set<string>();
		while (stack.length > 0) {
			const n = stack.pop() as string;
			if (n === to) return true;
			if (!seen.has(n)) {
				seen.add(n);
				const next = graph.get(n);
				if (next !== undefined) stack.push(...[...next].sort(byteCompare));
			}
		}
		return false;
	};
	for (const consumer of sortedKeys(graph)) {
		for (const target of [...(graph.get(consumer) as Set<string>)].sort(byteCompare)) {
			if (!reachable(target, consumer)) continue;
			let keys = blocked.get(consumer);
			if (keys === undefined) {
				keys = new Set();
				blocked.set(consumer, keys);
			}
			for (const k of sortedKeys(aliases)) if (aliases.get(k) === target) keys.add(k);
			diagnostics.push({ source_id: consumer, code: "cyclic-note-link", message: `keeping source link to ${target}` });
		}
	}
	return { blocked, diagnostics };
}

function validName(name: string): boolean {
	return name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\") && !hasControl(name);
}

/** `markdown::file_name`: the decoded last path segment of a URL. */
export function fileNameOfUrl(url: string): string | undefined {
	const u = parseUrl(url);
	if (u === undefined || !u.pathname.startsWith("/")) return undefined;
	const path = pathOf(u);
	const name = decodeSegment(path.slice(path.lastIndexOf("/") + 1));
	return name !== undefined && validName(name) ? name : undefined;
}

/** `markdown::folder_file_suffix`: the decoded path below a folder module's content root. */
export function folderFileSuffix(url: string): string[] | undefined {
	const u = parseUrl(url);
	if (u === undefined) return undefined;
	const split = splitOnce(pathOf(u), "/mod_folder/content/0/");
	if (split === undefined) return undefined;
	const parts: string[] = [];
	for (const raw of split[1].split("/")) {
		const p = decodeSegment(raw);
		if (p === undefined) return undefined;
		parts.push(p);
	}
	if (parts.length < 2 || parts.some((p) => !validName(p))) return undefined;
	return parts;
}

// ---------- Unix path helpers with `std::path::Path` component semantics ----------

interface Comps {
	root: boolean;
	parts: string[];
}
function comps(p: string): Comps {
	const root = p.startsWith("/");
	const raw = p.split("/");
	const parts: string[] = [];
	raw.forEach((x, i) => {
		if (x === "") return;
		if (x === "." && !(i === 0 && !root)) return;
		parts.push(x);
	});
	return { root, parts };
}
function fromComps(c: Comps): string {
	return (c.root ? "/" : "") + c.parts.join("/");
}
function pathParent(p: string): string | undefined {
	const c = comps(p);
	if (c.parts.length === 0) return undefined;
	return fromComps({ root: c.root, parts: c.parts.slice(0, -1) });
}
function stripPrefix(p: string, base: string): string | undefined {
	const a = comps(p);
	const b = comps(base);
	if (a.root !== b.root || b.parts.length > a.parts.length) return undefined;
	for (let i = 0; i < b.parts.length; i++) if (a.parts[i] !== b.parts[i]) return undefined;
	return a.parts.slice(b.parts.length).join("/");
}
function endsWithParts(p: string, suffix: readonly string[]): boolean {
	const a = comps(p).parts;
	if (suffix.length > a.length) return false;
	return suffix.every((s, i) => a[a.length - suffix.length + i] === s);
}

function isDir(p: string): boolean {
	try {
		return fs.statSync(p).isDirectory();
	} catch {
		return false;
	}
}
function isFile(p: string): boolean {
	try {
		return fs.statSync(p).isFile();
	} catch {
		return false;
	}
}

function candidates(dir: string, name: string, found: string[], count: { n: number }): void {
	if (!isDir(dir)) return;
	let names: string[];
	try {
		names = fs.readdirSync(dir).sort(byteCompare);
	} catch (error) {
		throw new Error(ioMessage(error));
	}
	for (const entry of names) {
		count.n += 1;
		if (count.n > 10000) throw new Error("local file scan exceeds 10000 entries");
		const p = rustJoin(dir, entry);
		let m: fs.Stats;
		try {
			m = fs.lstatSync(p);
		} catch (error) {
			throw new Error(ioMessage(error));
		}
		if (m.isDirectory()) candidates(p, name, found, count);
		else if (m.isFile() && entry === name) found.push(p);
	}
}

function artifactPath(doc: TomlDocument, owner: string, url: string): string | undefined {
	const key = urlKey(url);
	const table = (doc.root.aot("artifacts") ?? []).find((t) => {
		if (t.str("owner_source_id") !== owner) return false;
		const single = t.str("source_url");
		if (single !== undefined && urlKey(single) === key) return true;
		const many = t.value("source_urls");
		return Array.isArray(many) && many.some((u) => typeof u === "string" && urlKey(u) === key);
	});
	return table?.str("path");
}

function originKey(url: string): string | null | undefined {
	const u = parseUrl(url);
	if (u === undefined) return undefined;
	return originOf(u);
}

/** Saved collections: matches each referenced file to exactly one local file below its capture directory. */
export function resolveLocalFiles(course: Course, destination: string, doc: TomlDocument): { map: LinkMap; diagnostics: Diagnostic[] } {
	const inputDir = course.input_dir;
	if (inputDir === null) {
		return {
			map: new Map(),
			diagnostics: [{ source_id: course.source.id, code: "no-local-provenance", message: "live files require verified source material" }],
		};
	}
	const map: LinkMap = new Map();
	const diagnostics: Diagnostic[] = [];
	const courseOrigin = originKey(course.source.url);
	for (const s of course.sections) {
		const contexts: (Activity | null)[] = [...s.activities, null];
		for (const context of contexts) {
			const refs = context !== null ? context.files : (course.direct_files.get(s.source.id) ?? []);
			for (const f of refs) {
				const key = urlKey(f.source.url);
				const recorded = artifactPath(doc, f.owner_id, f.source.url);
				if (recorded !== undefined) {
					let ok = false;
					try {
						ok = isFile(relativeFile(destination, recorded));
					} catch {
						ok = false;
					}
					if (ok) {
						map.set(key, recorded);
						continue;
					}
				}
				const name = fileNameOfUrl(f.source.url);
				const fileOrigin = originKey(f.source.url);
				const same =
					fileOrigin === undefined || courseOrigin === undefined ? fileOrigin === courseOrigin : fileOrigin !== null && fileOrigin === courseOrigin;
				if (!same) {
					diagnostics.push({
						source_id: f.source.id,
						code: "external-source-link",
						message: "external file stays online without a verified local association",
					});
					continue;
				}
				let capture: string | undefined;
				if (context?.capture != null) capture = pathParent(context.capture);
				if (capture === undefined) {
					if (context !== null) capture = s.capture_dir === null ? undefined : rustJoin(s.capture_dir, context.title);
					else capture = s.capture_dir ?? rustJoin(inputDir, s.title);
				}
				const found: string[] = [];
				if (name !== undefined && capture !== undefined) {
					const relative = stripPrefix(capture, inputDir);
					if (relative !== undefined) {
						const scope = relative === "" ? destination : rustJoin(destination, relative);
						let safe = true;
						try {
							safePath(scope);
						} catch {
							safe = false;
						}
						if (safe) {
							candidates(scope, name, found, { n: 0 });
							const suffix = folderFileSuffix(f.source.url);
							if (suffix !== undefined) {
								const kept = found.filter((p) => {
									const r = stripPrefix(p, scope);
									return r !== undefined && endsWithParts(r, suffix);
								});
								found.splice(0, found.length, ...kept);
							}
						}
					}
				}
				if (found.length === 1) {
					const rel = stripPrefix(found[0] as string, destination);
					if (rel === undefined) throw new Error("prefix not found");
					relativeFile(destination, rel);
					map.set(key, rel);
				} else {
					diagnostics.push({
						source_id: f.source.id,
						code: found.length > 1 ? "ambiguous-local-file" : "unavailable-file",
						message: `${context !== null ? context.title : s.title}: ${f.label}`,
					});
				}
			}
		}
	}
	return { map, diagnostics };
}

export { encodeSegment };
