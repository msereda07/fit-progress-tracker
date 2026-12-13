// Pure CPU-bound HTML link extraction and Markdown rendering for the generic crawler.
// Executed in parallel across `node:worker_threads` workers via `crawl-worker.ts` (or in-process fallback).

import { trim } from "../shared/text";
import { decodeSegment, hrefOf, parseUrl, queryPairs } from "../shared/url";
import { classifyUrl, type FetchType } from "../shared/whitelist";
import { attr, innerHtml, parseDocument, select, selectFirst, text as nodeText } from "./dom";
import { fileNameOfUrl, fragment } from "./markdown";
import type { LinkMap } from "./model";
import { cleanUrl, urlKey } from "./moodle";

export interface ExtractedLink {
	url: string;
	title: string;
	type: FetchType;
}

export interface ParsedCrawlPage {
	url: string;
	base: string;
	title: string;
	content: string;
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

/** Extracts title, main HTML content, and deduplicated outgoing links (a, img, video, source, video iframes). */
export function extractPageLinks(url: string, base: string, html: string): ParsedCrawlPage {
	const { doc } = parseDocument(html);
	const firstText = (css: string): string | null => {
		const el = selectFirst(doc, css);
		if (el === undefined) return null;
		const t = nodeText(el).trim();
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
		if (h !== undefined && nodeText(h).trim() !== "") contentHeading = nodeText(h).trim();
	}
	const documentTitle = firstText("title");
	const title = listingName(documentTitle ?? heading) ?? contentHeading ?? documentTitle ?? heading ?? url;

	const scope = main ?? doc;
	const selfKeys = new Set([urlKey(url), urlKey(base)]);
	const seen = new Set<string>();
	const links: ExtractedLink[] = [];

	const add = (rawHref: string | undefined, rawTitle: string, hintedType?: FetchType): void => {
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
		const label = rawTitle.replace(/\s+/g, " ").trim() || fileNameOfUrl(href) || href;
		const type = hintedType ?? classifyUrl(parsed);
		links.push({ url: href, title: label, type });
	};

	for (const a of select(scope, "a[href]")) {
		const href = attr(a, "href");
		const label = nodeText(a) || attr(a, "title") || attr(a, "aria-label") || "";
		add(href, label);
	}
	for (const img of select(scope, "img[src]")) {
		const src = attr(img, "src");
		if (!src || src.startsWith("data:")) continue;
		const label = attr(img, "alt") || attr(img, "title") || "";
		add(src, label, "img");
	}
	for (const video of select(scope, "video[src]")) {
		add(attr(video, "src"), attr(video, "title") || "Video", "video");
	}
	for (const source of select(scope, "video source[src]")) {
		add(attr(source, "src"), attr(source, "title") || "Video", "video");
	}
	for (const iframe of select(scope, "iframe[src]")) {
		const src = attr(iframe, "src");
		if (!src) continue;
		const cleaned = cleanUrl(base, src);
		const parsed = cleaned ? parseUrl(cleaned) : undefined;
		if (!parsed) continue;
		const videoUrl = normalizeIframeVideo(parsed);
		if (videoUrl) add(videoUrl, attr(iframe, "title") || "Video", "video");
	}

	return {
		url,
		base,
		title,
		content: main === undefined ? "" : innerHtml(main),
		links,
	};
}

export interface RenderCrawlInput {
	title: string;
	url: string;
	finalUrl: string;
	content: string;
	notePath: string;
}

export function renderCrawlMarkdown(page: RenderCrawlInput, links: LinkMap): Buffer {
	const title = page.title.replaceAll("[", "\\[").replaceAll("]", "\\]");
	const body = fragment(page.content, page.finalUrl, page.notePath, links);
	return Buffer.from(`# [${title}](${page.url})\n\n${trim(body)}\n`, "utf8");
}

export function renderCrawlPair(
	page: RenderCrawlInput,
	links: LinkMap,
): { upstream: Buffer; rendered: Buffer } {
	const upstream = renderCrawlMarkdown(page, new Map());
	const rendered = links.size === 0 ? upstream : renderCrawlMarkdown(page, links);
	return { upstream, rendered };
}
