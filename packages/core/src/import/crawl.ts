// Pure generic BFS web/resource crawler and single-node importer.
// Crawls from any configured start page up to `limits.depth`, respecting `limits.allowUrls` and `limits.allowTypes`.
// Links outside crawl depth or filtered by URL/type whitelists are recorded in `[[links]]` as gray graph nodes;
// `importSingleNode` fetches a clicked gray node directly (bypassing depth/whitelists) and updates its children.

import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import { CookieJar } from "tough-cookie";
import type { GraphContentType, ScanNodeChild, ScanNodeResult, ScanNodeSection } from "../contract";
import { LiveError, type Limits } from "../net/errors";
import { type FetchedResource, MoodleSession } from "../net/http";
import type { SessionPayload } from "../net/session-payload";
import { OwnedStage, sweepDeadSessions } from "../net/stage";
import {
	cleanDisplayName,
	cleanFileNameForDisk,
	realFileNameOf,
	resolveFileTitle,
} from "../shared/names";
import { rsplitOnce } from "../shared/text";
import { decodeSegment, parseUrl, pathOf, queryPairs } from "../shared/url";
import {
	classifyUrl,
	DEFAULT_START_PAGE,
	type FetchType,
	normalizeStartPage,
	typeAllowed,
	urlAllowed,
} from "../shared/whitelist";
import { relativeFile } from "../storage/discovery";
import {
	type ArtifactInput,
	artifactForUrl,
	get,
	publishesLocalChange,
	recordLocalUpdate,
	selectArtifactPath,
	set,
	upsertSection,
	upsertWork,
	validateMetadata,
} from "../storage/import";
import { entries, field, publishNew, replaceChecked } from "../storage/manifest";
import { refreshProgress, setField } from "../storage/progress";
import { absolute } from "../storage/subjects";
import { ensureDir, safePath } from "../storage/workspace";
import type { TomlDocument } from "../toml/document";
import {
	extractPageLinks,
	type ExtractedLink,
	type ExtractedSection,
	type ParsedCrawlPage,
	renderCrawlPair,
} from "./crawl-parse";
import { interruptible } from "./live";
import { fileNameOfUrl } from "./markdown";
import type { Diagnostic, Section, Source } from "./model";
import { urlKey } from "./moodle";
import { artifactLinks, type ImportReport, name, setWorkPath } from "./saved";
import { countEvent, fileEvent, type LiveSink, phaseEvent } from "./sink";
import { publishArtifact, subjectManifest } from "./web";
import { CrawlWorkerPool } from "./worker-pool";

export { extractPageLinks, type ExtractedLink, type ExtractedSection, type ParsedCrawlPage };

/** Minimum outgoing links inside an HTML section before creating a dedicated section folder and graph section node. */
export const MIN_SECTION_LINKS = 2;

const PAGE_BUDGET = 100;
const FILE_BUDGET = 250;
const PAGE_EXTENSIONS = new Set(["php", "html", "htm", "shtml", "xhtml", "asp", "aspx", "jsp", "cgi"]);

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

function defaultConcurrency(): number {
	const cpus = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
	return Math.max(4, Math.min(12, cpus * 2));
}

function asLive(error: unknown): LiveError {
	if (error instanceof LiveError) return error;
	throw error;
}

function isFile(path: string): boolean {
	try {
		return fs.statSync(path).isFile();
	} catch {
		return false;
	}
}

function relativeIsFile(destination: string, path: string): boolean {
	try {
		return isFile(relativeFile(destination, path));
	} catch {
		return false;
	}
}

interface CrawledPageNode {
	kind: "web";
	url: string;
	finalUrl: string;
	parentUrl: string | null;
	depth: number;
	pathOrder: readonly number[];
	title: string;
	content: string;
	sections: ExtractedSection[];
	sectionTitle: string | null;
	sectionAnchor: string | null;
	type: "web";
}

interface CrawledFileNode {
	kind: "file";
	url: string;
	finalUrl: string;
	parentUrl: string | null;
	depth: number;
	pathOrder: readonly number[];
	title: string;
	sectionTitle: string | null;
	sectionAnchor: string | null;
	type: FetchType;
	stagedPath: string;
	bytes: number;
	maxBytes: bigint;
	filename: string | null;
}

type CrawledNode = CrawledPageNode | CrawledFileNode;

interface PendingLink {
	url: string;
	parentUrl: string | null;
	depth: number;
	pathOrder: readonly number[];
	title: string;
	sectionTitle: string | null;
	sectionAnchor: string | null;
	type: FetchType;
	reason: "out_of_range" | "filtered" | "failed";
}

function comparePathOrder(
	a: { depth: number; pathOrder: readonly number[] },
	b: { depth: number; pathOrder: readonly number[] },
): number {
	if (a.depth !== b.depth) return a.depth - b.depth;
	const len = Math.min(a.pathOrder.length, b.pathOrder.length);
	for (let i = 0; i < len; i++) {
		const diff = (a.pathOrder[i] ?? 0) - (b.pathOrder[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return a.pathOrder.length - b.pathOrder.length;
}

function joinRel(dir: string, leaf: string): string {
	const cleanDir = dir.replace(/^\/+|\/+$/g, "");
	const cleanLeaf = leaf.replace(/^\/+/, "");
	return cleanDir === "" ? cleanLeaf : `${cleanDir}/${cleanLeaf}`;
}

function stripMdExtension(relPath: string): string {
	return relPath.replace(/\.md$/i, "");
}

function urlFallbackStem(url: string): string {
	const parsed = parseUrl(url);
	if (!parsed) return "page";
	const rawSeg = pathOf(parsed)
		.split("/")
		.filter((s) => s !== "")
		.at(-1);
	let stem = rawSeg ? name(decodeSegment(rawSeg) ?? rawSeg, "page") : name(parsed.hostname.toLowerCase(), "index");
	const split = rsplitOnce(stem, ".");
	if (split !== undefined && PAGE_EXTENSIONS.has(asciiLower(split[1])) && split[0] !== "") {
		stem = split[0];
	}
	if (parsed.search !== "") {
		const id = queryPairs(parsed).find(([k]) => k === "id")?.[1];
		if (id) stem = `${stem}-${name(id, "id")}`;
	}
	return stem || "page";
}

function pageNoteStem(url: string, title: string): string {
	const looksLikeUrl = /^https?:\/\//i.test(title.trim());
	if (!looksLikeUrl && title.trim() !== "") {
		return name(title, urlFallbackStem(url));
	}
	return urlFallbackStem(url);
}

function treeNotePath(parentDir: string, url: string, title: string): string {
	return joinRel(parentDir, `${pageNoteStem(url, title)}.md`);
}

function treeFilePath(
	parentDir: string,
	url: string,
	filename: string | null,
	title: string,
	cleanNames = false,
): string {
	const realName = realFileNameOf(filename, url, url);
	const rawName = realName ?? fileNameOfUrl(url) ?? `${name(title, "file")}.bin`;
	const formatted = cleanNames ? cleanFileNameForDisk(rawName) : rawName;
	const safeName = name(formatted, "file");
	return joinRel(parentDir, safeName);
}

function formatLinkTitle(
	url: string,
	finalUrl: string,
	filename: string | null,
	anchorLabel: string | null,
	type: FetchType,
	cleanNames: boolean,
): string {
	if (type !== "web") {
		return resolveFileTitle({ filename, finalUrl, url, anchorLabel, cleanNames });
	}
	const base = (anchorLabel ?? "").trim() || fileNameOfUrl(finalUrl) || url;
	return cleanNames ? cleanDisplayName(base) : base;
}

function cleanSections(sections: readonly ExtractedSection[], cleanNames: boolean): ExtractedSection[] {
	if (!cleanNames) return [...sections];
	return sections.map((sec) => {
		const cleaned = cleanDisplayName(sec.title);
		return {
			...sec,
			title: cleaned || sec.title,
			matchText: sec.matchText ?? sec.title,
		};
	});
}

function childDirForPageNote(notePath: string, isRootPage: boolean): string {
	if (isRootPage && !notePath.includes("/")) return "";
	return stripMdExtension(notePath);
}

function artifactIds(doc: TomlDocument): Set<string> {
	const out = new Set<string>();
	for (const t of doc.root.aot("artifacts") ?? []) {
		const id = get(t, "id");
		if (id !== undefined) out.add(id);
	}
	return out;
}

function nextArtifactId(doc: TomlDocument, owner: string, url: string, reserved: Set<string>): string {
	const existing = artifactForUrl(doc, owner, url);
	const id = existing === undefined ? undefined : get(existing, "id");
	if (id !== undefined) return id;
	for (let n = 1; ; n++) {
		const candidate = `artifact-${n}`;
		if (!reserved.has(candidate)) {
			reserved.add(candidate);
			return candidate;
		}
	}
}

function nextLinkId(doc: TomlDocument): string {
	const taken = new Set((doc.root.aot("links") ?? []).map((t) => get(t, "id")).filter((id): id is string => id !== undefined));
	for (let n = 1; ; n++) {
		const candidate = `link-${n}`;
		if (!taken.has(candidate)) return candidate;
	}
}

function localPath(destination: string, doc: TomlDocument, owner: string, url: string): string | undefined {
	const t = artifactForUrl(doc, owner, url);
	const path = t === undefined ? undefined : get(t, "path");
	return path !== undefined && relativeIsFile(destination, path) ? path : undefined;
}

function emptySection(id: string, url: string, title: string): Section {
	return { source: { id, url }, title, summary_html: "", capture_dir: null, activities: [] };
}

function sectionPath(doc: TomlDocument, sid: string): string {
	const row = entries(doc, "sections").find((t) => get(t, "id") === sid);
	const found = row === undefined ? undefined : get(row, "path");
	if (found === undefined) throw new Error("crawl section has no path");
	return found;
}

async function stagedBytesAsync(path: string, expectedBytes: number, maxBytes: bigint): Promise<Buffer | undefined> {
	try {
		const stat = await fsp.lstat(path);
		if (!stat.isFile() || stat.isSymbolicLink()) return undefined;
		if (stat.size > Number(maxBytes) || stat.size !== expectedBytes) return undefined;
		const b = await fsp.readFile(path);
		return b.length === expectedBytes ? b : undefined;
	} catch {
		return undefined;
	}
}

function setCrawlStartUrl(doc: TomlDocument, startUrl: string): void {
	if (!doc.root.has("crawl")) doc.setTable(doc.root, "crawl");
	const crawlTable = doc.root.table("crawl");
	if (crawlTable === undefined) throw new Error("invalid [crawl] table");
	setField(doc, crawlTable, "start_url", startUrl);
}

/** Reads `[crawl].start_url` recorded in an existing subject manifest, if any. */
export function recordedStartUrl(destination: string): string | null {
	try {
		const [, doc, original] = subjectManifest(destination, null, "");
		if (original === null) return null;
		const crawlTable = doc.root.table("crawl");
		const start = crawlTable?.str("start_url");
		if (start) return start;
		const crawlSection = entries(doc, "sections").find((t) => (get(t, "source_id") ?? "").startsWith("crawl:"));
		return crawlSection?.str("source_url") ?? null;
	} catch {
		return null;
	}
}

function upsertLinkRow(
	doc: TomlDocument,
	url: string,
	title: string,
	parentId: string | null,
	type: GraphContentType,
	reason: string,
): string {
	if (!doc.root.has("links")) doc.ensureCollection("links");
	const list = doc.root.aot("links") ?? [];
	const key = urlKey(url);
	const existing = list.find((t) => {
		const u = get(t, "url");
		return u !== undefined && urlKey(u) === key;
	});
	if (existing !== undefined) {
		set(doc, existing, "title", title);
		if (parentId !== null) set(doc, existing, "parent", parentId);
		else doc.remove(existing, "parent");
		set(doc, existing, "type", type);
		set(doc, existing, "reason", reason);
		return field(existing, "id");
	}
	const id = nextLinkId(doc);
	const rows: [string, string][] = [
		["id", id],
		["url", url],
		["title", title],
		["type", type],
		["reason", reason],
	];
	if (parentId !== null) rows.push(["parent", parentId]);
	doc.pushTable(doc.root, "links", rows);
	return id;
}

function removeLinksForUrls(doc: TomlDocument, urls: readonly string[]): void {
	const keys = new Set(urls.map((u) => urlKey(u)));
	const list = doc.root.aot("links") ?? [];
	for (const row of [...list]) {
		const u = get(row, "url");
		if (u !== undefined && keys.has(urlKey(u))) {
			doc.removeTable(doc.root, "links", row);
		}
	}
}

function writeSubject(
	destination: string,
	manifestPath: string,
	historical: TomlDocument,
	doc: TomlDocument,
	original: Buffer | null,
	localChangeArg: boolean,
): number {
	let localChange = localChangeArg;
	const known = new Set(entries(historical, "items").map((t) => get(t, "id")));
	localChange ||= entries(doc, "items").some((t) => {
		const id = get(t, "id");
		return id !== undefined && !known.has(id);
	});
	if (localChange) recordLocalUpdate(doc);
	validateMetadata(destination, doc);
	refreshProgress(doc);
	ensureDir(destination);
	const bytes = doc.toString();
	if (original === null) {
		publishNew(manifestPath, doc);
	} else if (!original.equals(Buffer.from(bytes, "utf8"))) {
		try {
			replaceChecked(manifestPath, original, doc);
		} catch (error) {
			throw new Error(`${message(error)}; published files preserved, retry import`);
		}
	}
	return entries(doc, "items").length;
}

/**
 * Pure generic BFS crawl from `startUrlInput` up to `limits.depth`, respecting `limits.allowUrls` and
 * `limits.allowTypes`. Uses concurrent pooled HTTP fetching plus `node:worker_threads` for HTML parsing
 * and Markdown rendering, while sorting results by deterministic BFS path order before publishing.
 * Links outside depth or excluded by whitelists are recorded in `[[links]]` as gray nodes.
 */
export async function crawlGenericWith(
	session: MoodleSession,
	startUrlInput: string,
	destinationArg: string,
	code: string | null,
	title: string | null,
	limits: Limits,
	stage: OwnedStage,
	sink: LiveSink,
): Promise<ImportReport> {
	safePath(destinationArg);
	const destination = absolute(destinationArg);
	const startUrl = normalizeStartPage(startUrlInput);
	if (startUrl === undefined) throw new Error(`crawl: invalid start URL: ${startUrlInput}`);

	// Respect user-deleted links on re-crawl so deleted nodes stay as gray links until explicitly re-imported.
	const deletedKeys = new Set<string>();
	try {
		const [, existingDoc, existingOriginal] = subjectManifest(destination, null, "");
		if (existingOriginal !== null) {
			for (const row of existingDoc.root.aot("links") ?? []) {
				const u = get(row, "url");
				if (u && get(row, "reason") === "deleted") deletedKeys.add(urlKey(u));
			}
		}
	} catch {
		// New destination without manifest yet.
	}

	const cleanNames = Boolean(limits.cleanNames);
	session.enablePooling();
	const pool = new CrawlWorkerPool();
	try {
		sink.event(phaseEvent("pages"));
		interface QueueEntry {
			url: string;
			parentUrl: string | null;
			depth: number;
			pathOrder: readonly number[];
			label: string | null;
			sectionTitle: string | null;
			sectionAnchor: string | null;
		}
		const queue: QueueEntry[] = [];
		const queued = new Set<string>([urlKey(startUrl)]);
		const fetchedKeys = new Set<string>();
		const nodes: CrawledNode[] = [];
		const pendingLinks: PendingLink[] = [];
		const diagnostics: Diagnostic[] = [];
		let pageCount = 0;
		let fileCount = 0;

		const processEntry = async (entry: QueueEntry, onEnqueue?: () => void): Promise<void> => {
			if (sink.cancelled()) throw LiveError.cancelled();
			const entryKey = urlKey(entry.url);
			if (fetchedKeys.has(entryKey)) return;

			let resource: FetchedResource;
			try {
				resource = await interruptible(
					sink,
					session.fetchResource(new URL(entry.url), stage, limits, { checkType: entry.depth > 0 }),
				);
			} catch (error) {
				const e = asLive(error);
				if (e.code === "cancelled") throw e;
				if (entry.depth === 0) throw e;
				if (e.stage === "session") throw e;
				const guessedType = classifyUrl(new URL(entry.url));
				pendingLinks.push({
					url: entry.url,
					parentUrl: entry.parentUrl,
					depth: entry.depth,
					pathOrder: entry.pathOrder,
					title: formatLinkTitle(entry.url, entry.url, null, entry.label, guessedType, cleanNames),
					sectionTitle: entry.sectionTitle,
					sectionAnchor: entry.sectionAnchor,
					type: guessedType,
					reason: "failed",
				});
				diagnostics.push({ source_id: entryKey, code: e.code, message: `${entry.url}: ${e.message}` });
				sink.event(
					fileEvent(
						fileCount + 1,
						fileCount + 1,
						entry.url,
						entry.label ?? entry.url,
						"failed",
						[e.code, e.message],
						e.signIn,
					),
				);
				return;
			}

			if (resource.kind === "skipped") {
				pendingLinks.push({
					url: entry.url,
					parentUrl: entry.parentUrl,
					depth: entry.depth,
					pathOrder: entry.pathOrder,
					title: formatLinkTitle(entry.url, resource.finalUrl, null, entry.label, resource.type, cleanNames),
					sectionTitle: entry.sectionTitle,
					sectionAnchor: entry.sectionAnchor,
					type: resource.type,
					reason: "filtered",
				});
				return;
			}

			const finalKey = urlKey(resource.finalUrl);
			if (fetchedKeys.has(entryKey) || fetchedKeys.has(finalKey)) return;
			fetchedKeys.add(entryKey);
			fetchedKeys.add(finalKey);

			if (resource.kind === "file") {
				const label = resolveFileTitle({
					filename: resource.filename,
					finalUrl: resource.finalUrl,
					url: entry.url,
					anchorLabel: entry.label,
					cleanNames,
				});
				if (fileCount >= FILE_BUDGET) {
					pendingLinks.push({
						url: entry.url,
						parentUrl: entry.parentUrl,
						depth: entry.depth,
						pathOrder: entry.pathOrder,
						title: label,
						sectionTitle: entry.sectionTitle,
						sectionAnchor: entry.sectionAnchor,
						type: resource.type,
						reason: "out_of_range",
					});
					diagnostics.push({ source_id: entryKey, code: "file-budget", message: `${FILE_BUDGET}-file budget reached` });
					return;
				}
				fileCount += 1;
				nodes.push({
					kind: "file",
					url: entry.url,
					finalUrl: resource.finalUrl,
					parentUrl: entry.parentUrl,
					depth: entry.depth,
					pathOrder: entry.pathOrder,
					title: label,
					sectionTitle: entry.sectionTitle,
					sectionAnchor: entry.sectionAnchor,
					type: resource.type,
					stagedPath: resource.path,
					bytes: resource.bytes,
					maxBytes: resource.maxBytes,
					filename: resource.filename,
				});
				sink.event(fileEvent(fileCount, fileCount, entry.url, label, "downloaded", null));
				return;
			}

			if (pageCount >= PAGE_BUDGET) {
				pendingLinks.push({
					url: entry.url,
					parentUrl: entry.parentUrl,
					depth: entry.depth,
					pathOrder: entry.pathOrder,
					title: formatLinkTitle(entry.url, resource.finalUrl, null, entry.label, "web", cleanNames),
					sectionTitle: entry.sectionTitle,
					sectionAnchor: entry.sectionAnchor,
					type: "web",
					reason: "out_of_range",
				});
				diagnostics.push({ source_id: entryKey, code: "page-budget", message: `${PAGE_BUDGET}-page budget reached` });
				return;
			}
			pageCount += 1;
			const parsed = await pool.extractPageLinks(entry.url, resource.finalUrl, resource.html);
			if (sink.cancelled()) throw LiveError.cancelled();
			const pageTitle = cleanNames ? cleanDisplayName(parsed.title) : parsed.title;
			const pageSections = cleanSections(parsed.sections, cleanNames);
			const sectionTitleByAnchor = new Map(pageSections.map((s) => [s.anchor, s.title]));
			nodes.push({
				kind: "web",
				url: entry.url,
				finalUrl: resource.finalUrl,
				parentUrl: entry.parentUrl,
				depth: entry.depth,
				pathOrder: entry.pathOrder,
				title: pageTitle,
				content: parsed.content,
				sections: pageSections,
				sectionTitle: entry.sectionTitle,
				sectionAnchor: entry.sectionAnchor,
				type: "web",
			});
			sink.event(countEvent("pages", pageCount, null));

			let enqueuedAny = false;
			for (let childIndex = 0; childIndex < parsed.links.length; childIndex++) {
				const child = parsed.links[childIndex]!;
				const childKey = urlKey(child.url);
				if (queued.has(childKey) || fetchedKeys.has(childKey)) continue;
				if (deletedKeys.has(childKey)) {
					// Respect user-deleted link: keep it gray and do not re-fetch automatically.
					continue;
				}
				const childUrl = new URL(child.url);
				const childOrder = [...entry.pathOrder, childIndex];
				const childSectionTitle =
					child.sectionAnchor !== null
						? (sectionTitleByAnchor.get(child.sectionAnchor) ?? child.sectionTitle)
						: child.sectionTitle;
				const withinDepth = entry.depth + 1 <= limits.depth;
				const allowedByUrl = urlAllowed(limits.allowUrls, childUrl);
				const allowedByType = typeAllowed(limits.allowTypes, child.type);
				if (withinDepth && allowedByUrl && allowedByType) {
					queued.add(childKey);
					queue.push({
						url: child.url,
						parentUrl: entry.url,
						depth: entry.depth + 1,
						pathOrder: childOrder,
						label: child.title,
						sectionTitle: childSectionTitle,
						sectionAnchor: child.sectionAnchor,
					});
					enqueuedAny = true;
				} else {
					pendingLinks.push({
						url: child.url,
						parentUrl: entry.url,
						depth: entry.depth + 1,
						pathOrder: childOrder,
						title: formatLinkTitle(child.url, child.url, null, child.title, child.type, cleanNames),
						sectionTitle: childSectionTitle,
						sectionAnchor: child.sectionAnchor,
						type: child.type,
						reason: !withinDepth ? "out_of_range" : "filtered",
					});
				}
			}
			if (enqueuedAny) onEnqueue?.();
		};

		// Fetch depth-0 start page first so depth-0 errors fail fast and depth-1 links fan out immediately.
		await processEntry({
			url: startUrl,
			parentUrl: null,
			depth: 0,
			pathOrder: [0],
			label: null,
			sectionTitle: null,
			sectionAnchor: null,
		});

		if (queue.length > 0) {
			const concurrency = Math.max(1, limits.concurrency ?? defaultConcurrency());
			let inFlight = 0;
			let fatalError: unknown = null;
			const waiters: (() => void)[] = [];
			const wakeWaiters = (): void => {
				while (waiters.length > 0) waiters.shift()!();
			};
			const nextEntry = async (): Promise<QueueEntry | undefined> => {
				while (true) {
					if (fatalError !== null) return undefined;
					if (sink.cancelled()) {
						fatalError = LiveError.cancelled();
						wakeWaiters();
						return undefined;
					}
					const item = queue.shift();
					if (item !== undefined) return item;
					if (inFlight === 0) return undefined;
					await new Promise<void>((resolve) => waiters.push(resolve));
				}
			};
			const workerLoop = async (): Promise<void> => {
				while (true) {
					const entry = await nextEntry();
					if (entry === undefined) return;
					inFlight += 1;
					try {
						await processEntry(entry, wakeWaiters);
					} catch (error) {
						if (fatalError === null) fatalError = error;
						wakeWaiters();
						return;
					} finally {
						inFlight -= 1;
						if (queue.length > 0 || inFlight === 0 || fatalError !== null) wakeWaiters();
					}
				}
			};
			const workerCount = Math.min(concurrency, PAGE_BUDGET + FILE_BUDGET);
			await Promise.all(Array.from({ length: workerCount }, () => workerLoop()));
			if (fatalError !== null) throw fatalError;
		}

		if (sink.cancelled()) throw LiveError.cancelled();

		// Sort by deterministic BFS path order so manifest IDs, file paths, and parent references are reproducible.
		nodes.sort(comparePathOrder);
		pendingLinks.sort(comparePathOrder);

		sink.event(phaseEvent("publish"));
		const rootNode = nodes[0];
		const subjectTitle = title ?? rootNode?.title ?? code ?? "subject";
		const [manifestPath, doc, original] = subjectManifest(destination, code, subjectTitle);
		safePath(manifestPath);
		validateMetadata(destination, doc);
		const historical = doc.clone();
		const reserved = artifactIds(doc);
		setCrawlStartUrl(doc, startUrl);

		const crawlSectionSourceId = `crawl:${startUrl}`;
		const rootSectionSlug = name(subjectTitle, "crawl");
		const rootSid = upsertSection(doc, emptySection(crawlSectionSourceId, startUrl, subjectTitle), rootSectionSlug);

		const links = artifactLinks(destination, doc, null);
		const urlToItemId = new Map<string, string>();
		for (const row of entries(doc, "items")) {
			const id = get(row, "id");
			const u = get(row, "source_url");
			if (id && u) urlToItemId.set(urlKey(u), id);
		}

		// Count outgoing links per (parentPage, sectionAnchor) across both crawled items and pending gray links.
		// Any HTML section with >= MIN_SECTION_LINKS (2) links gets its own subfolder and graph section node.
		const sectionLinkKeys = new Map<string, Set<string>>();
		const sectionCompositeKey = (parentKey: string, anchor: string): string => `${parentKey}::${anchor}`;
		const recordSectionChild = (parentUrl: string | null, anchor: string | null, childUrl: string): void => {
			if (!parentUrl || !anchor) return;
			const comp = sectionCompositeKey(urlKey(parentUrl), anchor);
			const setKeys = sectionLinkKeys.get(comp) ?? new Set<string>();
			setKeys.add(urlKey(childUrl));
			sectionLinkKeys.set(comp, setKeys);
		};
		for (const node of nodes) {
			if (node.parentUrl !== null) recordSectionChild(node.parentUrl, node.sectionAnchor, node.url);
		}
		for (const pending of pendingLinks) {
			recordSectionChild(pending.parentUrl, pending.sectionAnchor, pending.url);
		}
		const qualifiesAsSection = (parentUrl: string | null, anchor: string | null): boolean => {
			if (!parentUrl || !anchor) return false;
			return (sectionLinkKeys.get(sectionCompositeKey(urlKey(parentUrl), anchor))?.size ?? 0) >= MIN_SECTION_LINKS;
		};

		interface PageTreeMeta {
			workId: string;
			owner: string;
			sectionId: string;
			notePath: string;
			childDir: string;
			url: string;
		}
		const pageMetaByUrlKey = new Map<string, PageTreeMeta>();
		const createdPageSections = new Map<string, { sectionId: string; folderPath: string }>();

		const ensurePageSection = (
			parentMeta: PageTreeMeta,
			secTitle: string,
			secAnchor: string,
		): { sectionId: string; folderPath: string } => {
			const comp = sectionCompositeKey(urlKey(parentMeta.url), secAnchor);
			const cached = createdPageSections.get(comp);
			if (cached !== undefined) return cached;
			const secSourceId = `${parentMeta.owner}::page-section:${secAnchor}`;
			const preferredFolder = joinRel(parentMeta.childDir, name(secTitle, "section"));
			const secId = upsertSection(doc, emptySection(secSourceId, parentMeta.url, secTitle), preferredFolder);
			const secRow = entries(doc, "sections").find((t) => get(t, "id") === secId);
			if (secRow !== undefined) {
				set(doc, secRow, "parent", parentMeta.sectionId);
				set(doc, secRow, "parent_item", parentMeta.workId);
				set(doc, secRow, "found_in", parentMeta.notePath);
				set(doc, secRow, "found_anchor", secAnchor);
			}
			const actualFolder = sectionPath(doc, secId);
			ensureDir(relativeFile(destination, actualFolder));
			const info = { sectionId: secId, folderPath: actualFolder };
			createdPageSections.set(comp, info);
			return info;
		};

		let localChange = false;
		let rootNote: string | null = null;
		const crawledWebItemIds = new Set<string>();
		const fetchedUrlKeys = new Set<string>();

		// Register work items in deterministic BFS order so parent pages & section folders exist before children.
		interface ItemRecord {
			node: CrawledNode;
			owner: string;
			workId: string;
			artifactId: string;
			predictedPath: string;
		}
		const itemRecords: ItemRecord[] = [];
		const takenPaths = new Set<string>();

		for (const node of nodes) {
			const isRootPage = node.depth === 0 && node.parentUrl === null;
			const parentMeta = node.parentUrl !== null ? pageMetaByUrlKey.get(urlKey(node.parentUrl)) : undefined;

			let targetSectionId = parentMeta?.sectionId ?? rootSid;
			let targetDir = parentMeta?.childDir ?? "";
			let explicitParentItem: string | null = parentMeta?.workId ?? null;

			if (
				parentMeta !== undefined &&
				node.sectionAnchor !== null &&
				node.sectionTitle !== null &&
				qualifiesAsSection(node.parentUrl, node.sectionAnchor)
			) {
				const secInfo = ensurePageSection(parentMeta, node.sectionTitle, node.sectionAnchor);
				targetSectionId = secInfo.sectionId;
				targetDir = secInfo.folderPath;
				// Hang directly under the page-section hub in the graph (remove.ts follows parent_item).
				explicitParentItem = null;
			} else if (parentMeta === undefined && node.parentUrl !== null) {
				explicitParentItem = urlToItemId.get(urlKey(node.parentUrl)) ?? null;
			}

			const owner =
				node.kind === "file"
					? `${crawlSectionSourceId}::file:${node.url}`
					: `${crawlSectionSourceId}::page:${node.url}`;
			const source: Source = { id: owner, url: node.url };
			const workId = upsertWork(doc, source, targetSectionId, node.title, node.kind === "file" ? "file" : "note", null);
			const itemRow = entries(doc, "items").find((t) => get(t, "id") === workId);
			if (itemRow !== undefined) {
				set(doc, itemRow, "node_type", node.type);
				set(doc, itemRow, "section", targetSectionId);
				if (explicitParentItem !== null && explicitParentItem !== workId) {
					set(doc, itemRow, "parent", explicitParentItem);
				} else {
					doc.remove(itemRow, "parent");
				}
			}
			urlToItemId.set(urlKey(node.url), workId);
			urlToItemId.set(urlKey(node.finalUrl), workId);
			fetchedUrlKeys.add(urlKey(node.url));
			fetchedUrlKeys.add(urlKey(node.finalUrl));
			if (node.kind === "web") crawledWebItemIds.add(workId);

			const artId = nextArtifactId(doc, owner, node.url, reserved);
			const preferred =
				node.kind === "file"
					? treeFilePath(targetDir, node.finalUrl, node.filename, node.title, cleanNames)
					: treeNotePath(targetDir, node.url, node.title);
			const predicted =
				localPath(destination, doc, owner, node.url) ??
				selectArtifactPath(destination, doc, artId, preferred, false, takenPaths);
			takenPaths.add(predicted);
			links.set(urlKey(node.url), predicted);
			links.set(urlKey(node.finalUrl), predicted);
			itemRecords.push({ node, owner, workId, artifactId: artId, predictedPath: predicted });

			if (node.kind === "web") {
				const meta: PageTreeMeta = {
					workId,
					owner,
					sectionId: targetSectionId,
					notePath: predicted,
					childDir: childDirForPageNote(predicted, isRootPage),
					url: node.url,
				};
				pageMetaByUrlKey.set(urlKey(node.url), meta);
				pageMetaByUrlKey.set(urlKey(node.finalUrl), meta);
			}
		}

		// Read staged binary files concurrently, then publish in deterministic order so note links point to local files.
		const fileRecords = itemRecords.filter(
			(rec): rec is ItemRecord & { node: CrawledFileNode } => rec.node.kind === "file",
		);
		const fileBytesList = await Promise.all(
			fileRecords.map((rec) => stagedBytesAsync(rec.node.stagedPath, rec.node.bytes, rec.node.maxBytes)),
		);
		for (let i = 0; i < fileRecords.length; i++) {
			const rec = fileRecords[i]!;
			const bytes = fileBytesList[i];
			if (bytes === undefined) {
				diagnostics.push({
					source_id: rec.owner,
					code: "material-read-failed",
					message: `${rec.node.url}: staged file unreadable`,
				});
				continue;
			}
			const input: ArtifactInput = {
				id: rec.artifactId,
				owner_source_id: rec.owner,
				work_item_id: rec.workId,
				source_url: rec.node.url,
				source_urls: rec.node.finalUrl !== rec.node.url ? [rec.node.finalUrl] : [],
				preferred_path: rec.predictedPath,
				upstream: bytes,
				rendered: bytes,
				reuse_local: rec.node.stagedPath,
			};
			const published = publishArtifact(destination, historical, doc, input, false);
			localChange ||= publishesLocalChange(published.outcome);
			diagnostics.push(...published.diagnostics);
			if (published.path !== null) {
				setWorkPath(doc, rec.workId, published.path);
				links.set(urlKey(rec.node.url), published.path);
				links.set(urlKey(rec.node.finalUrl), published.path);
			}
		}

		// Render all web Markdown notes in parallel across worker threads, then publish in deterministic order.
		const webRecords = itemRecords
			.map((rec, index) => ({ rec, index }))
			.filter(
				(entry): entry is { rec: ItemRecord & { node: CrawledPageNode }; index: number } =>
					entry.rec.node.kind === "web",
			);
		const renderedPairs = await Promise.all(
			webRecords.map(({ rec }) =>
				pool.renderCrawlPair(
					{
						title: rec.node.title,
						url: rec.node.url,
						finalUrl: rec.node.finalUrl,
						content: rec.node.content,
						notePath: rec.predictedPath,
						sections: rec.node.sections,
					},
					links,
				),
			),
		);
		for (let i = 0; i < webRecords.length; i++) {
			const { rec, index } = webRecords[i]!;
			const pair = renderedPairs[i]!;
			const input: ArtifactInput = {
				id: rec.artifactId,
				owner_source_id: rec.owner,
				work_item_id: rec.workId,
				source_url: rec.node.url,
				source_urls: rec.node.finalUrl !== rec.node.url ? [rec.node.finalUrl] : [],
				preferred_path: rec.predictedPath,
				upstream: pair.upstream,
				rendered: pair.rendered,
				reuse_local: null,
			};
			const published = publishArtifact(destination, historical, doc, input, true);
			localChange ||= publishesLocalChange(published.outcome);
			diagnostics.push(...published.diagnostics);
			if (published.path !== null) {
				setWorkPath(doc, rec.workId, published.path);
				if (index === 0 && rootNote === null) rootNote = published.path;
			}
		}

		// Remove [[links]] entries that were imported, plus stale non-deleted link children of re-crawled web pages.
		const crawledPageSectionIds = new Set<string>();
		for (const sec of entries(doc, "sections")) {
			const pItem = get(sec, "parent_item");
			const secId = get(sec, "id");
			if (secId && pItem && crawledWebItemIds.has(pItem)) crawledPageSectionIds.add(secId);
		}
		const existingLinks = doc.root.aot("links") ?? [];
		for (const row of [...existingLinks]) {
			const u = get(row, "url");
			const parent = get(row, "parent");
			const reason = get(row, "reason");
			if (u !== undefined && fetchedUrlKeys.has(urlKey(u))) {
				doc.removeTable(doc.root, "links", row);
				continue;
			}
			if (
				parent !== undefined &&
				(crawledWebItemIds.has(parent) || crawledPageSectionIds.has(parent)) &&
				reason !== "deleted"
			) {
				doc.removeTable(doc.root, "links", row);
			}
		}

		// Record all newly discovered unfetched links in [[links]], grouping multi-link sections under section nodes.
		const seenPending = new Set<string>();
		for (const pending of pendingLinks) {
			const key = urlKey(pending.url);
			if (fetchedUrlKeys.has(key) || urlToItemId.has(key) || seenPending.has(key)) continue;
			seenPending.add(key);
			const parentMeta = pending.parentUrl !== null ? pageMetaByUrlKey.get(urlKey(pending.parentUrl)) : undefined;
			let parentId: string | null = parentMeta?.workId ?? (pending.parentUrl !== null ? (urlToItemId.get(urlKey(pending.parentUrl)) ?? null) : null);
			if (
				parentMeta !== undefined &&
				pending.sectionAnchor !== null &&
				pending.sectionTitle !== null &&
				qualifiesAsSection(pending.parentUrl, pending.sectionAnchor)
			) {
				const secInfo = ensurePageSection(parentMeta, pending.sectionTitle, pending.sectionAnchor);
				parentId = secInfo.sectionId;
			}
			upsertLinkRow(doc, pending.url, pending.title, parentId, pending.type, pending.reason);
		}

		const workItems = writeSubject(destination, manifestPath, historical, doc, original, localChange);
		sink.event(countEvent("publish", workItems, workItems));
		return { manifest: manifestPath, root_note: rootNote, work_items: workItems, diagnostics, organisation: [] };
	} finally {
		await pool.close();
		await session.close();
	}
}

/** Resolves the target directory, section ID, and explicit item parent for an on-demand imported node. */
function resolveImportPlacement(
	doc: TomlDocument,
	resolvedParent: string | null,
	rootSid: string,
): { targetDir: string; targetSectionId: string; explicitParentItem: string | null } {
	if (resolvedParent === null) {
		return { targetDir: "", targetSectionId: rootSid, explicitParentItem: null };
	}
	const secRow = entries(doc, "sections").find((t) => get(t, "id") === resolvedParent);
	if (secRow !== undefined) {
		const secPath = get(secRow, "path") ?? "";
		return {
			targetDir: secRow.str("parent_item") !== undefined || secRow.str("found_anchor") !== undefined ? secPath : "",
			targetSectionId: resolvedParent,
			explicitParentItem: null,
		};
	}
	const itemRow = entries(doc, "items").find((t) => get(t, "id") === resolvedParent);
	if (itemRow !== undefined) {
		const itemPath = get(itemRow, "path");
		const itemSection = get(itemRow, "section") ?? rootSid;
		const isRootNote = itemPath !== undefined && !itemPath.includes("/") && get(itemRow, "parent") === undefined;
		const dir = itemPath !== undefined ? childDirForPageNote(itemPath, isRootNote) : "";
		return { targetDir: dir, targetSectionId: itemSection, explicitParentItem: resolvedParent };
	}
	return { targetDir: "", targetSectionId: rootSid, explicitParentItem: resolvedParent };
}

/**
 * Fetches one clicked gray node directly (bypassing crawl depth & URL/type whitelists), promotes it from `[[links]]`
 * to `[[items]]` inside the tree folder matching its parent, and if it is a web page, creates page-sections for
 * multi-link sections (>= 2 links) and updates its direct children in `[[links]]`.
 */
export async function importSingleNodeWith(
	session: MoodleSession,
	destinationArg: string,
	targetUrlInput: string,
	parentIdArg: string | null,
	limits: Limits,
	stage: OwnedStage,
	sink: LiveSink,
): Promise<ImportReport> {
	safePath(destinationArg);
	const destination = absolute(destinationArg);
	const targetUrl = normalizeStartPage(targetUrlInput);
	if (targetUrl === undefined) throw new Error(`import-node: invalid URL: ${targetUrlInput}`);

	const [manifestPath, doc, original] = subjectManifest(destination, null, "");
	if (original === null) throw new Error("destination has no subject manifest");
	safePath(manifestPath);
	validateMetadata(destination, doc);
	const historical = doc.clone();

	// Look up matching [[links]] row to recover its parent & label if caller did not pass them.
	const targetKey = urlKey(targetUrl);
	const linkRow = (doc.root.aot("links") ?? []).find((t) => {
		const u = get(t, "url");
		return u !== undefined && urlKey(u) === targetKey;
	});
	const resolvedParent = parentIdArg ?? linkRow?.str("parent") ?? null;
	const linkTitle = linkRow?.str("title") ?? null;

	const cleanNames = Boolean(limits.cleanNames);
	session.enablePooling();
	try {
		sink.event(phaseEvent("pages"));
		const resource = await interruptible(
			sink,
			session.fetchResource(new URL(targetUrl), stage, limits, { checkType: false }),
		);
		if (resource.kind === "skipped") {
			throw new Error(`import-node: resource unexpectedly skipped: ${targetUrl}`);
		}
		if (sink.cancelled()) throw LiveError.cancelled();

		sink.event(phaseEvent("publish"));
		const crawlStart = doc.root.table("crawl")?.str("start_url") ?? targetUrl;
		const crawlSectionSourceId = `crawl:${crawlStart}`;
		const existingCrawlSection = entries(doc, "sections").find((t) =>
			(get(t, "source_id") ?? "").startsWith("crawl:"),
		);
		const rootSid =
			existingCrawlSection !== undefined
				? field(existingCrawlSection, "id")
				: upsertSection(
						doc,
						emptySection(crawlSectionSourceId, crawlStart, doc.root.str("title") ?? "Crawled"),
						name(doc.root.str("title") ?? "crawl", "crawl"),
					);

		const placement = resolveImportPlacement(doc, resolvedParent, rootSid);
		if (placement.targetDir !== "") {
			ensureDir(relativeFile(destination, placement.targetDir));
		}

		const reserved = artifactIds(doc);
		const links = artifactLinks(destination, doc, null);
		const diagnostics: Diagnostic[] = [];
		let localChange = false;
		let rootNote: string | null = null;
		let newItemId: string;

		if (resource.kind === "file") {
			const label = resolveFileTitle({
				filename: resource.filename,
				finalUrl: resource.finalUrl,
				url: targetUrl,
				anchorLabel: linkTitle,
				cleanNames,
			});
			const owner = `${crawlSectionSourceId}::file:${targetUrl}`;
			newItemId = upsertWork(doc, { id: owner, url: targetUrl }, placement.targetSectionId, label, "file", null);
			const itemRow = entries(doc, "items").find((t) => get(t, "id") === newItemId);
			if (itemRow !== undefined) {
				set(doc, itemRow, "node_type", resource.type);
				set(doc, itemRow, "section", placement.targetSectionId);
				if (placement.explicitParentItem !== null && placement.explicitParentItem !== newItemId) {
					set(doc, itemRow, "parent", placement.explicitParentItem);
				} else {
					doc.remove(itemRow, "parent");
				}
			}
			const bytes = await stagedBytesAsync(resource.path, resource.bytes, resource.maxBytes);
			if (bytes === undefined) throw new Error(`${targetUrl}: staged file unreadable`);
			const artId = nextArtifactId(doc, owner, targetUrl, reserved);
			const preferred = treeFilePath(placement.targetDir, resource.finalUrl, resource.filename, label, cleanNames);
			const predicted =
				localPath(destination, doc, owner, targetUrl) ??
				selectArtifactPath(destination, doc, artId, preferred, false, new Set());
			const published = publishArtifact(
				destination,
				historical,
				doc,
				{
					id: artId,
					owner_source_id: owner,
					work_item_id: newItemId,
					source_url: targetUrl,
					source_urls: resource.finalUrl !== targetUrl ? [resource.finalUrl] : [],
					preferred_path: predicted,
					upstream: bytes,
					rendered: bytes,
					reuse_local: resource.path,
				},
				false,
			);
			localChange ||= publishesLocalChange(published.outcome);
			diagnostics.push(...published.diagnostics);
			if (published.path !== null) setWorkPath(doc, newItemId, published.path);
			sink.event(fileEvent(1, 1, targetUrl, label, "downloaded", null));
		} else {
			const parsed = extractPageLinks(targetUrl, resource.finalUrl, resource.html);
			const rawPageTitle = parsed.title || linkTitle || targetUrl;
			const pageTitle = cleanNames ? cleanDisplayName(rawPageTitle) : rawPageTitle;
			const pageSectionsList = cleanSections(parsed.sections, cleanNames);
			const sectionTitleByAnchor = new Map(pageSectionsList.map((s) => [s.anchor, s.title]));
			const owner = `${crawlSectionSourceId}::page:${targetUrl}`;
			newItemId = upsertWork(doc, { id: owner, url: targetUrl }, placement.targetSectionId, pageTitle, "note", null);
			const itemRow = entries(doc, "items").find((t) => get(t, "id") === newItemId);
			if (itemRow !== undefined) {
				set(doc, itemRow, "node_type", "web");
				set(doc, itemRow, "section", placement.targetSectionId);
				if (placement.explicitParentItem !== null && placement.explicitParentItem !== newItemId) {
					set(doc, itemRow, "parent", placement.explicitParentItem);
				} else {
					doc.remove(itemRow, "parent");
				}
			}
			const artId = nextArtifactId(doc, owner, targetUrl, reserved);
			const preferred = treeNotePath(placement.targetDir, targetUrl, pageTitle);
			const predicted =
				localPath(destination, doc, owner, targetUrl) ??
				selectArtifactPath(destination, doc, artId, preferred, false, new Set());
			links.set(urlKey(targetUrl), predicted);
			links.set(urlKey(resource.finalUrl), predicted);
			const pair = renderCrawlPair(
				{
					title: pageTitle,
					url: targetUrl,
					finalUrl: resource.finalUrl,
					content: parsed.content,
					notePath: predicted,
					sections: pageSectionsList,
				},
				links,
			);
			const published = publishArtifact(
				destination,
				historical,
				doc,
				{
					id: artId,
					owner_source_id: owner,
					work_item_id: newItemId,
					source_url: targetUrl,
					source_urls: resource.finalUrl !== targetUrl ? [resource.finalUrl] : [],
					preferred_path: predicted,
					upstream: pair.upstream,
					rendered: pair.rendered,
					reuse_local: null,
				},
				true,
			);
			localChange ||= publishesLocalChange(published.outcome);
			diagnostics.push(...published.diagnostics);
			const finalNotePath = published.path ?? predicted;
			if (published.path !== null) {
				setWorkPath(doc, newItemId, published.path);
				rootNote = published.path;
			}
			sink.event(countEvent("pages", 1, 1));

			// Update direct children of this newly imported page in `[[links]]`, grouping multi-link sections.
			const existingItemUrls = new Set<string>();
			for (const row of entries(doc, "items")) {
				const u = get(row, "source_url");
				if (u) existingItemUrls.add(urlKey(u));
			}
			const oldLinkId = linkRow?.str("id");
			for (const row of [...(doc.root.aot("links") ?? [])]) {
				const p = get(row, "parent");
				if (p === newItemId || (oldLinkId !== undefined && p === oldLinkId)) {
					if (get(row, "reason") === "deleted") set(doc, row, "parent", newItemId);
					else doc.removeTable(doc.root, "links", row);
				}
			}
			if (oldLinkId !== undefined) {
				for (const row of entries(doc, "items")) {
					if (get(row, "parent") === oldLinkId) set(doc, row, "parent", newItemId);
				}
			}

			// Count links per section on this newly imported page.
			const secCounts = new Map<string, number>();
			for (const child of parsed.links) {
				if (existingItemUrls.has(urlKey(child.url))) continue;
				if (child.sectionAnchor) secCounts.set(child.sectionAnchor, (secCounts.get(child.sectionAnchor) ?? 0) + 1);
			}
			const pageChildDir = childDirForPageNote(finalNotePath, false);
			const pageSections = new Map<string, string>();
			const ensureChildPageSection = (secTitle: string, secAnchor: string): string => {
				const cached = pageSections.get(secAnchor);
				if (cached !== undefined) return cached;
				const secSourceId = `${owner}::page-section:${secAnchor}`;
				const secId = upsertSection(
					doc,
					emptySection(secSourceId, targetUrl, secTitle),
					joinRel(pageChildDir, name(secTitle, "section")),
				);
				const secRow = entries(doc, "sections").find((t) => get(t, "id") === secId);
				if (secRow !== undefined) {
					set(doc, secRow, "parent", placement.targetSectionId);
					set(doc, secRow, "parent_item", newItemId);
					set(doc, secRow, "found_in", finalNotePath);
					set(doc, secRow, "found_anchor", secAnchor);
				}
				pageSections.set(secAnchor, secId);
				return secId;
			};

			for (const child of parsed.links) {
				const childKey = urlKey(child.url);
				if (existingItemUrls.has(childKey)) continue;
				const childUrl = new URL(child.url);
				const allowed = urlAllowed(limits.allowUrls, childUrl) && typeAllowed(limits.allowTypes, child.type);
				let childParent = newItemId;
				const childSecTitle =
					child.sectionAnchor !== null
						? (sectionTitleByAnchor.get(child.sectionAnchor) ?? child.sectionTitle)
						: child.sectionTitle;
				if (
					child.sectionAnchor !== null &&
					childSecTitle !== null &&
					(secCounts.get(child.sectionAnchor) ?? 0) >= MIN_SECTION_LINKS
				) {
					childParent = ensureChildPageSection(childSecTitle, child.sectionAnchor);
				}
				const childTitle = formatLinkTitle(child.url, child.url, null, child.title, child.type, cleanNames);
				upsertLinkRow(doc, child.url, childTitle, childParent, child.type, allowed ? "out_of_range" : "filtered");
			}
		}

		// Remove the promoted gray link row (and any duplicate matching the final redirected URL).
		removeLinksForUrls(doc, [targetUrl, resource.finalUrl]);

		const workItems = writeSubject(destination, manifestPath, historical, doc, original, localChange);
		sink.event(countEvent("publish", workItems, workItems));
		return { manifest: manifestPath, root_note: rootNote, work_items: workItems, diagnostics, organisation: [] };
	} finally {
		await session.close();
	}
}

/**
 * Read-only depth-1 scan of a single node URL for first-click graph preview.
 * Fetches the URL without writing to disk or modifying the manifest, marks which discovered children are new
 * relative to the subject's existing `[[items]]` and `[[links]]`, and reports multi-link HTML sections.
 */
export async function scanNodeWith(
	session: MoodleSession,
	destinationArg: string,
	targetUrlInput: string,
	limits: Limits,
	stage: OwnedStage,
	sink: LiveSink,
): Promise<ScanNodeResult> {
	safePath(destinationArg);
	const destination = absolute(destinationArg);
	const targetUrl = normalizeStartPage(targetUrlInput);
	if (targetUrl === undefined) throw new Error(`scan-node: invalid URL: ${targetUrlInput}`);

	const importedKeys = new Set<string>();
	const trackedKeys = new Set<string>();
	try {
		const [, doc, original] = subjectManifest(destination, null, "");
		if (original !== null) {
			for (const row of entries(doc, "items")) {
				const u = get(row, "source_url");
				if (u) {
					const k = urlKey(u);
					importedKeys.add(k);
					trackedKeys.add(k);
				}
			}
			for (const row of doc.root.aot("links") ?? []) {
				const u = get(row, "url");
				if (u) trackedKeys.add(urlKey(u));
			}
		}
	} catch {
		// Destination without manifest yet: treat all discovered links as new.
	}

	const cleanNames = Boolean(limits.cleanNames);
	session.enablePooling();
	try {
		const resource = await interruptible(
			sink,
			session.fetchResource(new URL(targetUrl), stage, limits, { checkType: false }),
		);
		if (resource.kind === "skipped") {
			throw new Error(`scan-node: resource unexpectedly skipped: ${targetUrl}`);
		}
		if (sink.cancelled()) throw LiveError.cancelled();

		if (resource.kind === "file") {
			const label = resolveFileTitle({
				filename: resource.filename,
				finalUrl: resource.finalUrl,
				url: targetUrl,
				anchorLabel: targetUrl,
				cleanNames,
			});
			return {
				url: targetUrl,
				final_url: resource.finalUrl,
				kind: "file",
				title: label,
				type: resource.type,
				sections: [],
				children: [],
				new_count: 0,
			};
		}

		const parsed = extractPageLinks(targetUrl, resource.finalUrl, resource.html);
		const pageTitle = cleanNames ? cleanDisplayName(parsed.title) : parsed.title;
		const cleanedSections = cleanSections(parsed.sections, cleanNames);
		const sectionTitleByAnchor = new Map(cleanedSections.map((s) => [s.anchor, s.title]));
		const sectionCounts = new Map<string, { title: string; anchor: string; count: number }>();
		const children: ScanNodeChild[] = [];
		let newCount = 0;

		for (const child of parsed.links) {
			const key = urlKey(child.url);
			const alreadyImported = importedKeys.has(key);
			const isNew = !trackedKeys.has(key);
			if (isNew) newCount += 1;
			const childSecTitle =
				child.sectionAnchor !== null
					? (sectionTitleByAnchor.get(child.sectionAnchor) ?? child.sectionTitle)
					: child.sectionTitle;
			if (child.sectionAnchor && childSecTitle) {
				const existing = sectionCounts.get(child.sectionAnchor);
				if (existing) existing.count += 1;
				else sectionCounts.set(child.sectionAnchor, { title: childSecTitle, anchor: child.sectionAnchor, count: 1 });
			}
			children.push({
				url: child.url,
				title: formatLinkTitle(child.url, child.url, null, child.title, child.type, cleanNames),
				type: child.type,
				section_title: childSecTitle,
				section_anchor: child.sectionAnchor,
				is_new: isNew,
				already_imported: alreadyImported,
			});
		}

		const sections: ScanNodeSection[] = [...sectionCounts.values()]
			.filter((s) => s.count >= MIN_SECTION_LINKS)
			.map((s) => ({ title: s.title, anchor: s.anchor, child_count: s.count }));

		return {
			url: targetUrl,
			final_url: resource.finalUrl,
			kind: "page",
			title: pageTitle,
			type: "web",
			sections,
			children,
			new_count: newCount,
		};
	} finally {
		await session.close();
	}
}

async function withStage<T>(sink: LiveSink, body: (stage: OwnedStage) => Promise<T>): Promise<T> {
	const stage = OwnedStage.create(os.tmpdir());
	sweepDeadSessions(os.tmpdir(), stage.root);
	let result: { ok: true; value: T } | { ok: false; error: unknown };
	try {
		result = { ok: true, value: await body(stage) };
	} catch (error) {
		result = { ok: false, error };
	}
	sink.event(phaseEvent("cleanup"));
	try {
		stage.cleanup();
	} catch (error) {
		throw new Error(`${result.ok ? "operation completed" : message(result.error)}; ${message(error)}; recover ${stage.root}`);
	}
	if (result.ok) return result.value;
	throw result.error;
}

/** Builds a MoodleSession from a stdin SessionPayload, attaching Moodle, FIT, and site cookies when present. */
export function sessionFromPayload(payload: SessionPayload, targetUrl: string | null): MoodleSession {
	const roots = [new URL("https://moodle.vut.cz/")];
	let needsMoodle = false;
	if (targetUrl) {
		try {
			const parsed = new URL(targetUrl);
			if (parsed.hostname === "moodle.vut.cz") {
				roots.push(parsed);
				needsMoodle = true;
			}
		} catch {
			// Invalid URL is reported by runCrawl / runImportNode / runScanNode.
		}
	}
	let moodleJar = new CookieJar();
	try {
		moodleJar = payload.jar(roots);
	} catch (error) {
		if (needsMoodle) throw error;
	}
	const session = new MoodleSession(moodleJar);
	session.setFitCookies(payload.fitJar());
	session.setSiteCookies(payload.siteJar());
	return session;
}

/** High-level CLI entrypoint for `crawl`. */
export async function runCrawl(
	session: MoodleSession | null,
	urlArg: string | null,
	destination: string,
	code: string | null,
	title: string | null,
	limits: Limits,
	sink: LiveSink,
): Promise<ImportReport> {
	safePath(destination);
	const startUrl = urlArg ?? recordedStartUrl(destination) ?? DEFAULT_START_PAGE;
	const activeSession = session ?? new MoodleSession(new CookieJar());
	return withStage(sink, (stage) => crawlGenericWith(activeSession, startUrl, destination, code, title, limits, stage, sink));
}

/** High-level CLI entrypoint for `import-node`. */
export async function runImportNode(
	session: MoodleSession | null,
	url: string,
	parentId: string | null,
	destination: string,
	limits: Limits,
	sink: LiveSink,
): Promise<ImportReport> {
	safePath(destination);
	const activeSession = session ?? new MoodleSession(new CookieJar());
	return withStage(sink, (stage) => importSingleNodeWith(activeSession, destination, url, parentId, limits, stage, sink));
}

/** High-level CLI entrypoint for `scan-node` (read-only depth-1 preview scan). */
export async function runScanNode(
	session: MoodleSession | null,
	url: string,
	destination: string,
	limits: Limits,
	sink: LiveSink,
): Promise<ScanNodeResult> {
	safePath(destination);
	const activeSession = session ?? new MoodleSession(new CookieJar());
	return withStage(sink, (stage) => scanNodeWith(activeSession, destination, url, limits, stage, sink));
}
