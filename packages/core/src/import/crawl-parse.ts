// Pure CPU-bound HTML link extraction and Markdown rendering for the generic crawler.
// Executed in parallel across `node:worker_threads` workers via `crawl-worker.ts` (or in-process fallback).

import { trim } from "../shared/text";
import { decodeSegment, hrefOf, parseUrl, queryPairs } from "../shared/url";
import { classifyUrl, type FetchType } from "../shared/whitelist";
import { attr, classes, type DNode, innerHtml, parseDocument, selectFirst, text as nodeText } from "./dom";
import { fileNameOfUrl, fragment } from "./markdown";
import type { LinkMap } from "./model";
import { cleanUrl, urlKey } from "./moodle";

export interface ExtractedSection {
	title: string;
	anchor: string;
}

export interface ExtractedLink {
	url: string;
	title: string;
	type: FetchType;
	sectionTitle: string | null;
	sectionAnchor: string | null;
}

export interface ParsedCrawlPage {
	url: string;
	base: string;
	title: string;
	content: string;
	sections: ExtractedSection[];
	links: ExtractedLink[];
}

function withoutFragment(url: URL): URL {
	url.hash = "";
	if (url.href.endsWith("#")) url.href = url.href.slice(0, -1);
	return url;
}

/** Filters out obvious non-content action/auth links when extracting links from a generic HTML page. */
function isIgnoredLink(url: URL): boolean {
	const path = url.pathname.toLowerCase();
	if (
		path.includes("/login/") ||
		path.endsWith("/login") ||
		path.endsWith("/logout") ||
		path.includes("/logout.") ||
		path.includes("theme/image.php") ||
		path.includes("/pix/")
	) {
		return true;
	}
	for (const [k, v] of queryPairs(url)) {
		const kl = k.toLowerCase();
		const vl = v.toLowerCase();
		if (kl === "sesskey") return true;
		if (kl === "action" && (vl === "edit" || vl === "delete" || vl === "logout")) return true;
	}
	return false;
}

/** Normalizes YouTube/Vimeo embed iframes into watchable video URLs; returns null for non-video iframes. */
function normalizeIframeVideo(url: URL): string | null {
	const host = url.hostname.toLowerCase();
	if (host === "www.youtube.com" || host === "youtube.com" || host === "www.youtube-nocookie.com") {
		if (url.pathname === "/embed/videoseries") {
			const list = queryPairs(url).find(([k]) => k === "list")?.[1];
			return list ? `https://www.youtube.com/playlist?list=${encodeURIComponent(list)}` : null;
		}
		const match = /^\/embed\/([A-Za-z0-9_-]{6,})/.exec(url.pathname);
		if (match?.[1]) return `https://www.youtube.com/watch?v=${match[1]}`;
	}
	if (host === "player.vimeo.com") {
		const match = /^\/video\/([0-9]+)/.exec(url.pathname);
		if (match?.[1]) return `https://vimeo.com/${match[1]}`;
	}
	return null;
}

function listingName(title: string | null): string | null {
	const m = title === null ? null : /^Index of (\/\S*)$/.exec(title.trim());
	const last = m?.[1]?.split("/").filter((s) => s !== "").at(-1);
	return last === undefined ? null : (decodeSegment(last) ?? last);
}

const SKIP_WALK_TAGS = new Set(["script", "style", "nav", "noscript", "template", "svg"]);
const SUB_HEADING_TAGS = new Set(["h2", "h3", "h4", "h5", "h6"]);

function normalizeText(raw: string): string {
	return raw.replace(/\s+/g, " ").trim();
}

function makeSectionAnchor(title: string, taken: Set<string>): string {
	const ascii = title
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
	const base = `sec-${ascii || "section"}`;
	if (!taken.has(base)) {
		taken.add(base);
		return base;
	}
	for (let n = 2; ; n++) {
		const candidate = `${base}-${n}`;
		if (!taken.has(candidate)) {
			taken.add(candidate);
			return candidate;
		}
	}
}

function isSectionContainer(el: DNode): boolean {
	if (el.kind !== "element") return false;
	if (el.name === "section") return true;
	const cls = classes(el);
	if (el.name === "li" && cls.includes("section")) return true;
	if (cls.includes("course-section")) return true;
	if (attr(el, "data-for") === "section") return true;
	return false;
}

function findDirectSectionHeading(container: DNode): DNode | undefined {
	const search = (node: DNode, depth: number): DNode | undefined => {
		if (depth > 5) return undefined;
		for (const child of node.children) {
			if (child.kind !== "element") continue;
			if (SKIP_WALK_TAGS.has(child.name) || isSectionContainer(child)) continue;
			const cls = classes(child);
			if (cls.includes("sectionname") || cls.includes("section-title")) return child;
			if (SUB_HEADING_TAGS.has(child.name) || child.name === "h1") return child;
			const nested = search(child, depth + 1);
			if (nested !== undefined) return nested;
		}
		return undefined;
	};
	return search(container, 0);
}

/** Extracts title, main HTML content, detected page sections, and deduplicated outgoing links with section context. */
export function extractPageLinks(url: string, base: string, html: string): ParsedCrawlPage {
	const { doc } = parseDocument(html);
	const firstText = (css: string): string | null => {
		const el = selectFirst(doc, css);
		if (el === undefined) return null;
		const t = normalizeText(nodeText(el));
		return t === "" ? null : t;
	};
	const heading = firstText("h1");
	let main: ReturnType<typeof selectFirst>;
	for (const css of ["#region-main", "#content", "main", "[role='main']", "article", "#main", "body"]) {
		main = selectFirst(doc, css);
		if (main !== undefined) break;
	}
	let contentHeading: string | null = null;
	if (main !== undefined) {
		const h = selectFirst(main, "h1, h2");
		if (h !== undefined && normalizeText(nodeText(h)) !== "") contentHeading = normalizeText(nodeText(h));
	}
	const documentTitle = firstText("title");
	const title = listingName(documentTitle ?? heading) ?? contentHeading ?? documentTitle ?? heading ?? url;

	const scope = main ?? doc;
	const selfKeys = new Set([urlKey(url), urlKey(base)]);
	const seen = new Set<string>();
	const links: ExtractedLink[] = [];
	const sections: ExtractedSection[] = [];
	const takenAnchors = new Set<string>();
	const consumedHeadings = new Set<DNode>();

	const registerSection = (rawTitle: string): ExtractedSection | null => {
		const cleanTitle = normalizeText(rawTitle);
		if (cleanTitle === "") return null;
		const anchor = makeSectionAnchor(cleanTitle, takenAnchors);
		const sec: ExtractedSection = { title: cleanTitle, anchor };
		sections.push(sec);
		return sec;
	};

	const add = (
		rawHref: string | undefined,
		rawTitle: string,
		section: ExtractedSection | null,
		hintedType?: FetchType,
	): void => {
		if (!rawHref) return;
		const cleaned = cleanUrl(base, rawHref);
		if (!cleaned) return;
		const parsed = parseUrl(cleaned);
		if (!parsed) return;
		withoutFragment(parsed);
		if (isIgnoredLink(parsed)) return;
		const href = hrefOf(parsed);
		const key = urlKey(href);
		if (selfKeys.has(key) || seen.has(key)) return;
		seen.add(key);
		const label = normalizeText(rawTitle) || fileNameOfUrl(href) || href;
		const type = hintedType ?? classifyUrl(parsed);
		links.push({
			url: href,
			title: label,
			type,
			sectionTitle: section?.title ?? null,
			sectionAnchor: section?.anchor ?? null,
		});
	};

	const walk = (node: DNode, inherited: ExtractedSection | null): ExtractedSection | null => {
		let active = inherited;
		for (const child of node.children) {
			if (child.kind !== "element") continue;
			if (SKIP_WALK_TAGS.has(child.name)) continue;

			if (isSectionContainer(child)) {
				const headingEl = findDirectSectionHeading(child);
				let containerSection = active;
				if (headingEl !== undefined && !consumedHeadings.has(headingEl)) {
					consumedHeadings.add(headingEl);
					const registered = registerSection(nodeText(headingEl));
					if (registered !== null) containerSection = registered;
				}
				walk(child, containerSection);
				continue;
			}

			if (SUB_HEADING_TAGS.has(child.name) && !consumedHeadings.has(child)) {
				consumedHeadings.add(child);
				const registered = registerSection(nodeText(child));
				if (registered !== null) active = registered;
				walk(child, active);
				continue;
			}

			if (child.name === "a") {
				const href = attr(child, "href");
				const label = nodeText(child) || attr(child, "title") || attr(child, "aria-label") || "";
				add(href, label, active);
			} else if (child.name === "img") {
				const src = attr(child, "src");
				if (src && !src.startsWith("data:")) {
					const label = attr(child, "alt") || attr(child, "title") || "";
					add(src, label, active, "img");
				}
			} else if (child.name === "video") {
				add(attr(child, "src"), attr(child, "title") || "Video", active, "video");
			} else if (child.name === "source" && node.name === "video") {
				add(attr(child, "src"), attr(child, "title") || "Video", active, "video");
			} else if (child.name === "iframe") {
				const src = attr(child, "src");
				if (src) {
					const cleaned = cleanUrl(base, src);
					const parsed = cleaned ? parseUrl(cleaned) : undefined;
					const videoUrl = parsed ? normalizeIframeVideo(parsed) : null;
					if (videoUrl) add(videoUrl, attr(child, "title") || "Video", active, "video");
				}
			}

			const updated = walk(child, active);
			// Propagate heading-driven section switches out of plain layout wrappers (div/article/main).
			if (updated !== active && !isSectionContainer(child) && child.name !== "li") {
				active = updated;
			}
		}
		return active;
	};

	walk(scope, null);

	return {
		url,
		base,
		title,
		content: main === undefined ? "" : innerHtml(main),
		sections,
		links,
	};
}

export interface RenderCrawlInput {
	title: string;
	url: string;
	finalUrl: string;
	content: string;
	notePath: string;
	sections?: readonly ExtractedSection[];
}

function stripMarkdownHeadingText(raw: string): string {
	return normalizeText(
		raw
			.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
			.replace(/[*_`~]/g, "")
			.replace(/\\([[\]()*_`~#])/g, "$1"),
	).toLowerCase();
}

function injectSectionAnchors(markdown: string, sections: readonly ExtractedSection[] | undefined): string {
	if (!sections || sections.length === 0) return markdown;
	const pending = sections.map((sec) => ({
		anchor: sec.anchor,
		needle: normalizeText(sec.title).toLowerCase(),
		placed: false,
	}));
	const lines = markdown.split("\n");
	const out: string[] = [];
	for (const line of lines) {
		const headingMatch = /^#{1,6}\s+(.+)$/.exec(line);
		if (headingMatch?.[1]) {
			const clean = stripMarkdownHeadingText(headingMatch[1]);
			const hit = pending.find((entry) => !entry.placed && entry.needle !== "" && (clean === entry.needle || clean.includes(entry.needle)));
			if (hit) {
				hit.placed = true;
				out.push(`<a id="${hit.anchor}"></a>`, "");
			}
		}
		out.push(line);
	}
	// Fallback pass: if a section title appeared as bold/plain text rather than `#` heading, anchor its first line.
	const unplaced = pending.filter((entry) => !entry.placed && entry.needle !== "");
	if (unplaced.length > 0) {
		const secondPass: string[] = [];
		for (const line of out) {
			const clean = stripMarkdownHeadingText(line);
			const hit = unplaced.find((entry) => !entry.placed && clean !== "" && (clean === entry.needle || clean.startsWith(entry.needle)));
			if (hit) {
				hit.placed = true;
				secondPass.push(`<a id="${hit.anchor}"></a>`, "");
			}
			secondPass.push(line);
		}
		return secondPass.join("\n");
	}
	return out.join("\n");
}

export function renderCrawlMarkdown(page: RenderCrawlInput, links: LinkMap): Buffer {
	const title = page.title.replaceAll("[", "\\[").replaceAll("]", "\\]");
	const rawBody = fragment(page.content, page.finalUrl, page.notePath, links);
	const body = injectSectionAnchors(trim(rawBody), page.sections);
	return Buffer.from(`# [${title}](${page.url})\n\n${body}\n`, "utf8");
}

export function renderCrawlPair(
	page: RenderCrawlInput,
	links: LinkMap,
): { upstream: Buffer; rendered: Buffer } {
	const upstream = renderCrawlMarkdown(page, new Map());
	const rendered = links.size === 0 ? upstream : renderCrawlMarkdown(page, links);
	return { upstream, rendered };
}
