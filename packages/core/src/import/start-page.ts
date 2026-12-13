// General start-page structure detector for Fetch: inspects any HTML page (FIT Moodle
// customfrontpage, standard Moodle dashboards/categories, or generic university semester/subject
// listings) and extracts a selectable `semester -> subjects` catalog when present.

import { CookieJar } from "tough-cookie";
import type { CatalogSemester, CatalogSubject, StartPageCatalog } from "../contract";
import { MoodleSession } from "../net/http";
import { loginHtml } from "../net/html";
import { hasControl } from "../shared/text";
import { cleanUrl, endpointId, parseUrl, sameOrigin, urlKey } from "../shared/url";
import { normalizeStartPage } from "../shared/whitelist";
import { attr, type DNode, parseDocument, select, selectFirst, text } from "./dom";

const dropControls = (s: string): string => [...s].filter((c) => !hasControl(c)).join("");
const collapseWs = (s: string): string => dropControls(s).replace(/\s+/g, " ").trim();

const WINTER_RE = /\b(winter|zimn[ií]|zs|fall|autumn|podzimn[ií])\b/i;
const SUMMER_RE = /\b(summer|letn[ií]|ls|spring|jarn[ií])\b/i;
const ACADEMIC_YEAR_RE = /\b(20\d{2})\s*[/\-–]\s*(20\d{2}|\d{2})\b/;
const SINGLE_YEAR_RE = /\b(20\d{2})\b/;

const SEMESTER_HEADING_RE =
	/\b(semestr|semester|term|trimester|zimn[ií]|letn[ií]|winter|summer|fall|autumn|spring|ro[cč]n[ií]k|academic\s+year|zs\s*20\d{2}|ls\s*20\d{2}|20\d{2}\s*[/\-–]\s*(?:20)?\d{2})\b/i;

const COURSE_URL_HINT_RE = /\/course\/view\.php\b|\/study\/course\/|\/courses?\/[a-z0-9_-]+/i;
const NON_SUBJECT_PATH_RE = /\/(login|logout|user|profile|calendar|message|notifications|badges|admin|search|help|privacy|cookie|contact|about)\b/i;

/**
 * Normalizes a human semester heading (e.g. "Zimní semestr 2025/2026", "Letní 2025/26",
 * "Winter 2026-2027", "Spring 2026") into the workspace folder format `YYYY-YYYY/winter|summer`.
 */
export function normalizeSemesterKey(title: string): string | null {
	const clean = collapseWs(title);
	const isWinter = WINTER_RE.test(clean);
	const isSummer = SUMMER_RE.test(clean);
	if (!isWinter && !isSummer) return null;
	const term: "winter" | "summer" = isWinter ? "winter" : "summer";

	const pair = ACADEMIC_YEAR_RE.exec(clean);
	if (pair) {
		const y1 = Number(pair[1]);
		const raw2 = pair[2]!;
		const y2 = raw2.length === 2 ? Math.floor(y1 / 100) * 100 + Number(raw2) : Number(raw2);
		if (y2 === y1 + 1) return `${y1}-${y2}/${term}`;
	}

	const single = SINGLE_YEAR_RE.exec(clean);
	if (single) {
		const y = Number(single[1]);
		if (term === "winter") return `${y}-${y + 1}/winter`;
		return `${y - 1}-${y}/summer`;
	}

	return null;
}

/** Extracts an uppercase subject code (e.g. `IAL`, `IFJ`, `CS101`) from a title or URL when present. */
export function extractSubjectCode(title: string, url: string): string | null {
	const clean = collapseWs(title);
	// Moodle-style suffix or inline parentheses: "Algoritmy (IAL)" or "Algoritmy (IAL 2025/2026)"
	const paren = /\(([A-Za-z][A-Za-z0-9]{1,8})(?:\s+[^)]*)?\)/.exec(clean);
	if (paren?.[1]) return paren[1].toUpperCase();

	// Leading code: "IAL - Algoritmy", "IAL: Algoritmy", "[IAL] Algoritmy", "CS101 – Intro"
	const prefix = /^\[?([A-Z][A-Z0-9]{1,8})\]?\s*[-:–—]\s+\S/.exec(clean);
	if (prefix?.[1]) return prefix[1].toUpperCase();

	// URL segment like /study/course/IAL or /courses/CS101
	try {
		const parsed = new URL(url);
		const match = /\/(?:study\/course|courses?)\/([A-Za-z][A-Za-z0-9]{1,8})(?:\/|$)/i.exec(parsed.pathname);
		if (match?.[1]) return match[1].toUpperCase();
	} catch {
		// Ignore malformed URL.
	}

	return null;
}

function makeSemesterId(title: string, index: number): string {
	const slug = collapseWs(title)
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug ? `sem-${index}-${slug}` : `sem-${index}`;
}

function insideChrome(node: DNode): boolean {
	for (let p = node.parent; p !== null; p = p.parent) {
		if (p.kind !== "element") continue;
		if (p.name === "nav" || p.name === "header" || p.name === "footer" || p.name === "aside") return true;
		const role = (attr(p, "role") ?? "").toLowerCase();
		if (role === "navigation" || role === "banner" || role === "contentinfo") return true;
	}
	return false;
}

function isCandidateSubjectLink(url: string, label: string, base: URL): boolean {
	if (label.length < 2 || label.length > 180) return false;
	const parsed = parseUrl(url);
	if (!parsed) return false;
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
	if (urlKey(url) === urlKey(base.href)) return false;
	if (NON_SUBJECT_PATH_RE.test(parsed.pathname)) return false;
	// Skip direct file downloads when building a semester->subject course catalog.
	if (/\.(pdf|zip|tar|gz|png|jpe?g|gif|svg|mp4|mp3|docx?|pptx?|xlsx?)$/i.test(parsed.pathname)) return false;
	return true;
}

/** 1. FIT Moodle `#customfrontpage` (works regardless of exact URL path or mirror host). */
function detectMoodleCustomFrontpage(doc: DNode, sourceUrl: string, base: URL): CatalogSemester[] | null {
	const root = selectFirst(doc, "#customfrontpage");
	if (!root) return null;
	const semesters: CatalogSemester[] = [];
	const groups = select(root, "div.collapse[id^='collapse-']");
	groups.forEach((group, idx) => {
		const id = attr(group, "id") ?? `collapse-${idx}`;
		const controller = select(root, "a[aria-controls], a[href], button[aria-controls]").find(
			(a) => attr(a, "aria-controls") === id || attr(a, "href") === `#${id}`,
		);
		const heading = controller ? (selectFirst(controller, "h1, h2, h3, h4, h5, h6") ?? controller) : undefined;
		const title = collapseWs(heading ? text(heading) : id);
		const seen = new Set<string>();
		const subjects: CatalogSubject[] = [];
		for (const card of select(group, ".course-card .course-title a[href], .course-card a[href*='/course/view.php']")) {
			const href = attr(card, "href");
			if (!href) continue;
			const url = cleanUrl(sourceUrl, href);
			if (!url) continue;
			const parsed = parseUrl(url);
			if (!parsed || !sameOrigin(parsed, base) || endpointId(url, "/course/view.php") === undefined) continue;
			const key = urlKey(url);
			if (seen.has(key)) continue;
			seen.add(key);
			const courseTitle = collapseWs(text(card));
			if (!courseTitle) continue;
			subjects.push({ url, title: courseTitle, code: extractSubjectCode(courseTitle, url) });
		}
		if (subjects.length > 0) {
			semesters.push({
				id: makeSemesterId(title, idx),
				title,
				semester_key: normalizeSemesterKey(title),
				subjects,
			});
		}
	});
	return semesters.length > 0 ? semesters : null;
}

/** 2. Standard Moodle category trees, course listings, and dashboard course cards. */
function detectStandardMoodle(doc: DNode, sourceUrl: string, base: URL): CatalogSemester[] | null {
	const semesters: CatalogSemester[] = [];
	const globalSeen = new Set<string>();

	const categories = select(doc, ".course_category_tree .category, .courses-view-course-item-group, [data-region='courses-view'] section");
	categories.forEach((cat, idx) => {
		const heading = selectFirst(cat, ".categoryname, h1, h2, h3, h4, h5, .card-title");
		const title = collapseWs(heading ? text(heading) : "");
		if (!title) return;
		const subjects: CatalogSubject[] = [];
		for (const anchor of select(cat, "a[href*='/course/view.php']")) {
			const href = attr(anchor, "href");
			if (!href) continue;
			const url = cleanUrl(sourceUrl, href);
			if (!url) continue;
			const parsed = parseUrl(url);
			if (!parsed || !sameOrigin(parsed, base) || endpointId(url, "/course/view.php") === undefined) continue;
			const key = urlKey(url);
			if (globalSeen.has(key)) continue;
			const courseTitle = collapseWs(text(anchor));
			if (!courseTitle) continue;
			globalSeen.add(key);
			subjects.push({ url, title: courseTitle, code: extractSubjectCode(courseTitle, url) });
		}
		if (subjects.length > 0) {
			semesters.push({
				id: makeSemesterId(title, idx),
				title,
				semester_key: normalizeSemesterKey(title),
				subjects,
			});
		}
	});
	if (semesters.length > 0) return semesters;

	// Fallback for flat Moodle course lists (e.g. /my/ or /course/index.php with course cards).
	const flatAnchors = select(doc, ".coursebox a[href*='/course/view.php'], .dashboard-card a[href*='/course/view.php'], .courses a[href*='/course/view.php']");
	const flatSubjects: CatalogSubject[] = [];
	for (const anchor of flatAnchors) {
		const href = attr(anchor, "href");
		if (!href) continue;
		const url = cleanUrl(sourceUrl, href);
		if (!url) continue;
		const parsed = parseUrl(url);
		if (!parsed || !sameOrigin(parsed, base) || endpointId(url, "/course/view.php") === undefined) continue;
		const key = urlKey(url);
		if (globalSeen.has(key)) continue;
		const courseTitle = collapseWs(text(anchor));
		if (!courseTitle) continue;
		globalSeen.add(key);
		flatSubjects.push({ url, title: courseTitle, code: extractSubjectCode(courseTitle, url) });
	}
	if (flatSubjects.length >= 2) {
		return [
			{
				id: "sem-0-courses",
				title: "Courses",
				semester_key: null,
				subjects: flatSubjects,
			},
		];
	}
	return null;
}

const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "summary"]);

/** 3. Generic semester-structured HTML page (headings with semester/term titles followed by subject links). */
function detectGenericSemesterPage(doc: DNode, sourceUrl: string, base: URL): CatalogSemester[] | null {
	const root = selectFirst(doc, "main, [role='main'], #region-main, #content, article, body") ?? doc;
	const buckets: Array<{ title: string; subjects: CatalogSubject[]; seen: Set<string>; hasCourseHint: boolean }> = [];
	let current: (typeof buckets)[number] | null = null;

	const walk = (node: DNode): void => {
		if (node.kind === "element") {
			if (node.name === "script" || node.name === "style" || node.name === "noscript") return;
			if (insideChrome(node)) return;

			if (HEADING_TAGS.has(node.name)) {
				const headingText = collapseWs(text(node));
				if (headingText && headingText.length <= 120 && SEMESTER_HEADING_RE.test(headingText)) {
					current = { title: headingText, subjects: [], seen: new Set(), hasCourseHint: false };
					buckets.push(current);
					return;
				}
				// A non-semester major heading closes the current semester block if it's h1/h2.
				if (node.name === "h1" || node.name === "h2") {
					current = null;
				}
				return;
			}

			if (node.name === "a" && current !== null) {
				const href = attr(node, "href");
				if (href) {
					const url = cleanUrl(sourceUrl, href);
					const label = collapseWs(text(node));
					if (url && isCandidateSubjectLink(url, label, base)) {
						const key = urlKey(url);
						if (!current.seen.has(key)) {
							current.seen.add(key);
							const code = extractSubjectCode(label, url);
							if (code !== null || COURSE_URL_HINT_RE.test(url)) {
								current.hasCourseHint = true;
							}
							current.subjects.push({ url, title: label, code });
						}
					}
				}
				return;
			}
		}

		for (const child of node.children) walk(child);
	};

	walk(root);

	const nonEmpty = buckets.filter((b) => b.subjects.length > 0);
	const totalSubjects = nonEmpty.reduce((acc, b) => acc + b.subjects.length, 0);
	const anyCourseHint = nonEmpty.some((b) => b.hasCourseHint);
	// Require either multiple semesters, or at least 2 subjects under a semester heading (or 1 explicit course link).
	if (nonEmpty.length === 0 || (nonEmpty.length === 1 && totalSubjects < 2 && !anyCourseHint)) {
		return null;
	}

	return nonEmpty.map((b, idx) => ({
		id: makeSemesterId(b.title, idx),
		title: b.title,
		semester_key: normalizeSemesterKey(b.title),
		subjects: b.subjects,
	}));
}

/** Pure HTML parser: classifies a start page and returns its `semester -> subjects` catalog when structured. */
export function parseStartPageCatalog(html: string, sourceUrl: string, finalUrl = sourceUrl): StartPageCatalog {
	const base = parseUrl(finalUrl) ?? parseUrl(sourceUrl);
	const plain = (requiresAuth = false): StartPageCatalog => ({
		url: sourceUrl,
		final_url: finalUrl,
		structured: false,
		requires_auth: requiresAuth,
		kind: "plain",
		semesters: [],
	});

	if (!base) return plain(false);
	if (loginHtml(html)) return plain(true);

	const { doc } = parseDocument(html);
	if (selectFirst(doc, ".loginform, form[action*='/login/']") !== undefined && selectFirst(doc, "#customfrontpage") === undefined) {
		return plain(true);
	}

	const customFrontpage = detectMoodleCustomFrontpage(doc, finalUrl, base);
	if (customFrontpage) {
		return {
			url: sourceUrl,
			final_url: finalUrl,
			structured: true,
			requires_auth: false,
			kind: "moodle-frontpage",
			semesters: customFrontpage,
		};
	}

	const standardMoodle = detectStandardMoodle(doc, finalUrl, base);
	if (standardMoodle) {
		return {
			url: sourceUrl,
			final_url: finalUrl,
			structured: true,
			requires_auth: false,
			kind: "moodle-courses",
			semesters: standardMoodle,
		};
	}

	const generic = detectGenericSemesterPage(doc, finalUrl, base);
	if (generic) {
		return {
			url: sourceUrl,
			final_url: finalUrl,
			structured: true,
			requires_auth: false,
			kind: "semester-page",
			semesters: generic,
		};
	}

	return plain(false);
}

/** Live network probe for a start page URL (with optional authenticated session). */
export async function probeStartPage(session: MoodleSession | null, rawUrl: string): Promise<StartPageCatalog> {
	const normalized = normalizeStartPage(rawUrl);
	if (!normalized) throw new Error(`invalid start page URL: ${rawUrl}`);
	const activeSession = session ?? new MoodleSession(new CookieJar());
	try {
		const probed = await activeSession.probeHtml(new URL(normalized));
		if (probed.kind === "auth_required") {
			return {
				url: normalized,
				final_url: probed.finalUrl,
				structured: false,
				requires_auth: true,
				kind: "plain",
				semesters: [],
			};
		}
		if (probed.kind === "non_html") {
			return {
				url: normalized,
				final_url: probed.finalUrl,
				structured: false,
				requires_auth: false,
				kind: "plain",
				semesters: [],
			};
		}
		return parseStartPageCatalog(probed.html, normalized, probed.finalUrl);
	} finally {
		await activeSession.close();
	}
}
