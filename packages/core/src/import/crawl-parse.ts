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
	/** Raw heading/summary text from the page when `title` was enriched from a bare numeric label. */
	matchText?: string;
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
const HIDDEN_TEXT_CLASSES = new Set(["accesshide", "sr-only", "visually-hidden"]);

function normalizeText(raw: string): string {
	return raw.replace(/\s+/g, " ").trim();
}

/** Extracts visible text from a node while skipping screen-reader-only spans, scripts, SVGs, and action buttons. */
function visibleText(node: DNode): string {
	if (node.kind === "text") return node.data;
	if (node.kind !== "element") return "";
	if (SKIP_WALK_TAGS.has(node.name) || node.name === "button") return "";
	const cls = classes(node);
	if (cls.some((c) => HIDDEN_TEXT_CLASSES.has(c) || c === "dropdown-menu" || c === "badge")) return "";
	let out = "";
	for (const child of node.children) out += visibleText(child);
	return out;
}

function cleanNodeText(node: DNode): string {
	const cleaned = normalizeText(visibleText(node));
	return cleaned !== "" ? cleaned : normalizeText(nodeText(node));
}

/** True for bare numeric labels ("1", "02", "1.", "#3", "1-2") or generic Moodle placeholders ("Topic 1", "Téma 2", "Section 3"). */
function isBareOrGenericSectionTitle(raw: string): boolean {
	const t = normalizeText(raw);
	if (t === "") return true;
	if (/^#?\d+(?:\s*[-./)]\s*\d+)*\.?$/.test(t)) return true;
	if (/^(?:topic|section|t[ée]ma|sekce|odd[íi]l)\s*#?\d+\.?$/i.test(t)) return true;
	return false;
}

function leadingNumber(raw: string): string | null {
	const m = /^#?(\d+)\.?$/.exec(normalizeText(raw));
	return m?.[1] ?? null;
}

function shortDescriptiveText(raw: string): string | null {
	const t = normalizeText(raw)
		.replace(/^[-–—:|•·]+\s*/, "")
		.replace(/\s*[-–—:|•·]+$/, "");
	if (t.length < 2 || isBareOrGenericSectionTitle(t)) return null;
	// Prefer first sentence/line when a summary paragraph is long.
	const sentence = t.split(/(?<=[.!?])\s+/)[0] ?? t;
	const candidate = sentence.length <= 80 ? sentence : `${t.slice(0, 77).replace(/\s+\S*$/, "")}`;
	const trimmed = normalizeText(candidate).replace(/[.!?:;]+$/, "");
	return trimmed.length >= 2 && !isBareOrGenericSectionTitle(trimmed) ? trimmed : null;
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
	if (el.name === "section" || el.name === "details" || el.name === "fieldset") return true;
	const cls = classes(el);
	if (el.name === "li" && cls.includes("section")) return true;
	if (cls.includes("course-section")) return true;
	if (attr(el, "data-for") === "section") return true;
	if (attr(el, "role") === "region" && (attr(el, "aria-label") !== undefined || attr(el, "aria-labelledby") !== undefined)) {
		return true;
	}
	return false;
}

function isActivityNode(el: DNode): boolean {
	if (el.kind !== "element") return false;
	const cls = classes(el);
	return (el.name === "li" && cls.includes("activity")) || cls.includes("activity-item");
}

function findDirectSectionHeading(container: DNode): DNode | undefined {
	const search = (node: DNode, depth: number): DNode | undefined => {
		if (depth > 5) return undefined;
		for (const child of node.children) {
			if (child.kind !== "element") continue;
			if (SKIP_WALK_TAGS.has(child.name) || isSectionContainer(child) || isActivityNode(child)) continue;
			if (depth === 0 && (child.name === "summary" || child.name === "legend")) return child;
			const cls = classes(child);
			if (cls.includes("sectionname") || cls.includes("section-title") || cls.includes("card-header") || cls.includes("card-title")) {
				return child;
			}
			if (SUB_HEADING_TAGS.has(child.name) || child.name === "h1") return child;
			const nested = search(child, depth + 1);
			if (nested !== undefined) return nested;
		}
		return undefined;
	};
	return search(container, 0);
}

function hasLinkDescendant(node: DNode): boolean {
	for (const child of node.children) {
		if (child.kind !== "element") continue;
		if (child.name === "a" || hasLinkDescendant(child)) return true;
	}
	return false;
}

/** Finds a descriptive fallback title inside a section whose primary heading is a bare number ("1", "2", "3"). */
function findDescriptiveSectionFallback(container: DNode, skipEl?: DNode): string | null {
	// 1. Summary block (.summarytext, .summary, .section-summary): prefer heading/strong/first short paragraph.
	const summary = selectFirst(container, ".summarytext, .summary, .section-summary");
	if (summary !== undefined) {
		for (const sel of ["h1, h2, h3, h4, h5, h6", "strong, b", "p", "div"]) {
			const hit = selectFirst(summary, sel);
			if (hit !== undefined && hit !== skipEl) {
				const text = shortDescriptiveText(cleanNodeText(hit));
				if (text !== null) return text;
			}
		}
		const whole = shortDescriptiveText(cleanNodeText(summary));
		if (whole !== null) return whole;
	}
	// 2. Immediate next element sibling after the bare heading inside the container (e.g. `<section><h2>3</h2><p>Graph Algorithms</p>`).
	if (skipEl !== undefined) {
		const findSiblingAfter = (node: DNode): string | null => {
			const kids = node.children;
			for (let i = 0; i < kids.length; i++) {
				const child = kids[i]!;
				if (child === skipEl) {
					for (let j = i + 1; j < kids.length; j++) {
						const sib = kids[j]!;
						if (sib.kind === "text" && normalizeText(sib.data) === "") continue;
						if (
							sib.kind === "element" &&
							!SKIP_WALK_TAGS.has(sib.name) &&
							sib.name !== "a" &&
							!isSectionContainer(sib) &&
							!isActivityNode(sib) &&
							!hasLinkDescendant(sib)
						) {
							const text = shortDescriptiveText(cleanNodeText(sib));
							if (text !== null) return text;
						}
						break;
					}
					return null;
				}
				if (child.kind === "element" && !SKIP_WALK_TAGS.has(child.name) && !isSectionContainer(child) && !isActivityNode(child)) {
					const found = findSiblingAfter(child);
					if (found !== null) return found;
				}
			}
			return null;
		};
		const sibHit = findSiblingAfter(container);
		if (sibHit !== null) return sibHit;
	}
	// 3. First non-link label/heading inside the container (e.g., Moodle modtype_label or inner heading).
	const label = selectFirst(container, ".modtype_label h1, .modtype_label h2, .modtype_label h3, .modtype_label h4, .modtype_label strong");
	if (label !== undefined && label !== skipEl) {
		const text = shortDescriptiveText(cleanNodeText(label));
		if (text !== null) return text;
	}
	const search = (node: DNode, depth: number): string | null => {
		if (depth > 4) return null;
		for (const child of node.children) {
			if (child.kind !== "element" || child === skipEl) continue;
			if (SKIP_WALK_TAGS.has(child.name) || isSectionContainer(child) || isActivityNode(child) || child.name === "a") continue;
			if (SUB_HEADING_TAGS.has(child.name) || child.name === "strong" || child.name === "b" || (child.name === "p" && !hasLinkDescendant(child))) {
				const text = shortDescriptiveText(cleanNodeText(child));
				if (text !== null) return text;
			}
			const nested = search(child, depth + 1);
			if (nested !== null) return nested;
		}
		return null;
	};
	return search(container, 0);
}

function enrichSectionTitle(primary: string, fallback: string | null): string {
	const cleanPrimary = normalizeText(primary);
	if (!isBareOrGenericSectionTitle(cleanPrimary) || fallback === null) return cleanPrimary;
	const num = leadingNumber(cleanPrimary);
	if (num !== null) {
		// Avoid duplicating the number if the descriptive title already starts with it (e.g. "1. Úvod").
		if (new RegExp(`^#?0*${num}(?:\\b|[.\\s)-])`).test(fallback)) return fallback;
		return `${num} - ${fallback}`;
	}
	return fallback;
}

/** Extracts title, main HTML content, detected page sections, and deduplicated outgoing links with section context. */
export function extractPageLinks(url: string, base: string, html: string): ParsedCrawlPage {
	const { doc } = parseDocument(html);
	const firstText = (css: string): string | null => {
		const el = selectFirst(doc, css);
		if (el === undefined) return null;
		const t = cleanNodeText(el);
		return t === "" ? null : t;
	};
	const pageHeaderHeading = firstText(".page-header-headings h1");
	const heading = pageHeaderHeading ?? firstText("h1");
	let main: ReturnType<typeof selectFirst>;
	for (const css of ["#region-main", "#content", "main", "[role='main']", "article", "#main", "body"]) {
		main = selectFirst(doc, css);
		if (main !== undefined) break;
	}
	let mainH1: string | null = null;
	let mainH2: string | null = null;
	if (main !== undefined) {
		const h1 = selectFirst(main, "h1");
		if (h1 !== undefined) {
			const t = cleanNodeText(h1);
			if (t !== "") mainH1 = t;
		}
		const h2 = selectFirst(main, "h2");
		if (h2 !== undefined) {
			const t = cleanNodeText(h2);
			if (t !== "") mainH2 = t;
		}
	}
	const documentTitle = firstText("title");
	const title =
		listingName(documentTitle ?? heading) ??
		pageHeaderHeading ??
		mainH1 ??
		heading ??
		(mainH2 !== null && !isBareOrGenericSectionTitle(mainH2) ? mainH2 : null) ??
		documentTitle ??
		mainH2 ??
		url;

	const scope = main ?? doc;
	const selfKeys = new Set([urlKey(url), urlKey(base)]);
	const seen = new Set<string>();
	const links: ExtractedLink[] = [];
	const sections: ExtractedSection[] = [];
	const takenAnchors = new Set<string>();
	const consumedHeadings = new Set<DNode>();

	const registerSection = (rawTitle: string, rawMatch?: string): ExtractedSection | null => {
		const cleanTitle = normalizeText(rawTitle);
		if (cleanTitle === "") return null;
		const anchor = makeSectionAnchor(cleanTitle, takenAnchors);
		const sec: ExtractedSection = { title: cleanTitle, anchor };
		if (rawMatch && normalizeText(rawMatch) !== "" && normalizeText(rawMatch) !== cleanTitle) {
			sec.matchText = normalizeText(rawMatch);
		}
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

	const resolveContainerSection = (container: DNode): ExtractedSection | null => {
		const attrTitle = normalizeText(
			attr(container, "data-sectionname") ??
				attr(container, "aria-label") ??
				attr(container, "data-title") ??
				"",
		);
		const headingEl = findDirectSectionHeading(container);
		const headingText = headingEl !== undefined && !consumedHeadings.has(headingEl) ? cleanNodeText(headingEl) : "";
		if (headingEl !== undefined && headingText !== "") consumedHeadings.add(headingEl);

		// Pick the richer non-generic title between container attributes (`data-sectionname`) and direct heading.
		let primary = "";
		let matchText = "";
		if (headingText !== "" && !isBareOrGenericSectionTitle(headingText)) {
			primary = headingText;
			matchText = headingText;
		} else if (attrTitle !== "" && !isBareOrGenericSectionTitle(attrTitle)) {
			primary = attrTitle;
			matchText = headingText || attrTitle;
		} else {
			primary = headingText || attrTitle;
			matchText = primary;
		}

		if (primary === "") return null;
		const enriched = isBareOrGenericSectionTitle(primary)
			? enrichSectionTitle(primary, findDescriptiveSectionFallback(container, headingEl))
			: primary;
		return registerSection(enriched, matchText);
	};

	const walk = (node: DNode, inherited: ExtractedSection | null, insideActivity = false): ExtractedSection | null => {
		let active = inherited;
		const kids = node.children;
		for (let i = 0; i < kids.length; i++) {
			const child = kids[i]!;
			if (child.kind !== "element") continue;
			if (SKIP_WALK_TAGS.has(child.name)) continue;

			if (!insideActivity && isSectionContainer(child)) {
				const registered = resolveContainerSection(child);
				const containerSection = registered ?? active;
				walk(child, containerSection, false);
				continue;
			}

			if (isActivityNode(child)) {
				walk(child, active, true);
				continue;
			}

			if (!insideActivity && SUB_HEADING_TAGS.has(child.name) && !consumedHeadings.has(child)) {
				consumedHeadings.add(child);
				const rawHeading = cleanNodeText(child);
				let finalHeading = rawHeading;
				if (rawHeading !== "" && isBareOrGenericSectionTitle(rawHeading)) {
					// Peek at the immediate next element sibling for a descriptive title (e.g. `<h2>1</h2><p><strong>Úvod</strong></p>`).
					for (let j = i + 1; j < kids.length; j++) {
						const sib = kids[j]!;
						if (sib.kind === "text" && normalizeText(sib.data) === "") continue;
						if (
							sib.kind === "element" &&
							!SKIP_WALK_TAGS.has(sib.name) &&
							sib.name !== "a" &&
							!isSectionContainer(sib) &&
							!isActivityNode(sib) &&
							!hasLinkDescendant(sib)
						) {
							const sibText = shortDescriptiveText(cleanNodeText(sib));
							if (sibText !== null) finalHeading = enrichSectionTitle(rawHeading, sibText);
						}
						break;
					}
				}
				const registered = registerSection(finalHeading, rawHeading);
				if (registered !== null) active = registered;
				walk(child, active, false);
				continue;
			}

			if (child.name === "a") {
				const href = attr(child, "href");
				const label = cleanNodeText(child) || attr(child, "title") || attr(child, "aria-label") || "";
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

			const updated = walk(child, active, insideActivity);
			// Propagate heading-driven section switches out of plain layout wrappers (div/article/main).
			if (!insideActivity && updated !== active && !isSectionContainer(child) && child.name !== "li") {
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
			.replace(/\\([[\]()*_`~#\\])|[*_`~]/g, (_match, escaped?: string) => escaped ?? ""),
	).toLowerCase();
}

function injectSectionAnchors(markdown: string, sections: readonly ExtractedSection[] | undefined): string {
	if (!sections || sections.length === 0) return markdown;
	const pending = sections.map((sec) => ({
		anchor: sec.anchor,
		needles: [normalizeText(sec.title).toLowerCase(), ...(sec.matchText ? [normalizeText(sec.matchText).toLowerCase()] : [])].filter(
			(n) => n !== "",
		),
		placed: false,
	}));
	const matchesNeedles = (clean: string, needles: readonly string[], allowSubstring: boolean): boolean =>
		needles.some((needle) => clean === needle || (allowSubstring && needle.length >= 3 && clean.includes(needle)));

	const lines = markdown.split("\n");
	const out: string[] = [];
	for (const line of lines) {
		const headingMatch = /^#{1,6}\s+(.+)$/.exec(line);
		if (headingMatch?.[1]) {
			const clean = stripMarkdownHeadingText(headingMatch[1]);
			const hit = pending.find((entry) => !entry.placed && matchesNeedles(clean, entry.needles, true));
			if (hit) {
				hit.placed = true;
				out.push(`<a id="${hit.anchor}"></a>`, "");
			}
		}
		out.push(line);
	}
	// Fallback pass: if a section title appeared as bold/plain text rather than `#` heading, anchor its first line.
	const unplaced = pending.filter((entry) => !entry.placed && entry.needles.length > 0);
	if (unplaced.length > 0) {
		const secondPass: string[] = [];
		for (const line of out) {
			const clean = stripMarkdownHeadingText(line);
			const hit = unplaced.find(
				(entry) =>
					!entry.placed &&
					clean !== "" &&
					entry.needles.some((needle) => clean === needle || (needle.length >= 3 && clean.startsWith(needle))),
			);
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
