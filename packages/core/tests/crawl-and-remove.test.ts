import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { CookieJar } from "tough-cookie";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/engine";
import { crawlGenericWith, importSingleNodeWith } from "../src/import/crawl";
import { newLimits } from "../src/net/errors";
import { testSession } from "../src/net/testing";
import {
	classifyPath,
	classifyUrl,
	DEFAULT_ALLOWED_TYPES,
	DEFAULT_ALLOWED_URLS,
	DEFAULT_START_PAGE,
	normalizeContentType,
	normalizeStartPage,
	normalizeType,
	normalizeUrlRule,
	typeAllowed,
	urlAllowed,
} from "../src/shared/whitelist";
import { RecordingSink } from "./live-helpers";
import { onCleanup, runCleanups, stage } from "./net-helpers";

afterEach(runCleanups);

interface RouteReply {
	status?: number;
	contentType: string;
	body: string | Buffer;
}

async function startRouteServer(routes: Record<string, RouteReply>): Promise<{ origin: string; port: number; hits: string[] }> {
	const hits: string[] = [];
	const server = http.createServer((req, res) => {
		const url = req.url ?? "/";
		hits.push(url);
		const reply = routes[url];
		if (!reply) {
			res.writeHead(404, { "Content-Type": "text/plain" });
			res.end("not found");
			return;
		}
		const body = Buffer.isBuffer(reply.body) ? reply.body : Buffer.from(reply.body, "utf8");
		res.writeHead(reply.status ?? 200, {
			"Content-Type": reply.contentType,
			"Content-Length": String(body.length),
		});
		res.end(body);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	onCleanup(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
			}),
	);
	return { origin: `http://127.0.0.1:${port}`, port, hits };
}

function makeSession(origin: string, port: number) {
	return testSession(new CookieJar(), {
		origin: `${origin}/`,
		fixturePublicPort: port,
		deadlines: { headers: 500, idle: 1000, total: 2000 },
	});
}

function tempWorkspace(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "fpt-crawl-test-"));
	onCleanup(() => fs.rmSync(root, { recursive: true, force: true }));
	return root;
}

describe("whitelist & content classification", () => {
	it("normalizes start pages, URL rules, and matches hosts and path prefixes", () => {
		expect(DEFAULT_START_PAGE).toBe("https://moodle.vut.cz/local/customfrontpage/index.php");
		expect(DEFAULT_ALLOWED_URLS).toEqual(["moodle.vut.cz", "fit.vut.cz", "fit.vutbr.cz"]);
		expect(DEFAULT_ALLOWED_TYPES).toEqual(["doc", "web", "img", "code", "video"]);

		expect(normalizeStartPage("moodle.vut.cz/course/view.php?id=5#top")).toBe("https://moodle.vut.cz/course/view.php?id=5");
		expect(normalizeStartPage("ftp://moodle.vut.cz/x")).toBeUndefined();
		expect(normalizeStartPage("   ")).toBeUndefined();

		expect(normalizeUrlRule("https://WWW.FIT.VUT.CZ/study/course/IAL/?x=1#y")).toBe("www.fit.vut.cz/study/course/IAL");
		expect(normalizeUrlRule("fit.vut.cz/")).toBe("fit.vut.cz");
		expect(normalizeUrlRule("not a url")).toBeUndefined();

		const rules = ["moodle.vut.cz", "fit.vut.cz/study/course"];
		expect(urlAllowed(rules, new URL("https://moodle.vut.cz/a"))).toBe(true);
		expect(urlAllowed(rules, new URL("https://sub.moodle.vut.cz/a"))).toBe(true);
		expect(urlAllowed(rules, new URL("https://www.fit.vut.cz/study/course"))).toBe(true);
		expect(urlAllowed(rules, new URL("https://www.fit.vut.cz/study/course/IAL/index.php"))).toBe(true);
		expect(urlAllowed(rules, new URL("https://www.fit.vut.cz/study/course2/IAL"))).toBe(false);
		expect(urlAllowed(rules, new URL("https://www.fit.vut.cz/about"))).toBe(false);
		expect(urlAllowed([], new URL("https://moodle.vut.cz/a"))).toBe(false);
		expect(urlAllowed(undefined, new URL("https://example.org/anything"))).toBe(true);
	});

	it("normalizes and classifies doc, web, img, code, video, and link types", () => {
		expect(normalizeType("PDF")).toBe("doc");
		expect(normalizeType("docx")).toBe("doc");
		expect(normalizeType("pptx")).toBe("doc");
		expect(normalizeType("image")).toBe("img");
		expect(normalizeType("html")).toBe("web");
		expect(normalizeType("code")).toBe("code");
		expect(normalizeType("videos")).toBe("video");
		expect(normalizeType("link")).toBeUndefined();
		expect(normalizeContentType("link")).toBe("link");
		expect(normalizeContentType("external")).toBe("link");
		expect(typeAllowed(["doc", "web"], "doc")).toBe(true);
		expect(typeAllowed(["doc", "web"], "video")).toBe(false);

		expect(classifyUrl(new URL("https://example.org/slides.pptx"))).toBe("doc");
		expect(classifyUrl(new URL("https://example.org/report.docx"))).toBe("doc");
		expect(classifyUrl(new URL("https://example.org/lecture.pdf"))).toBe("doc");
		expect(classifyUrl(new URL("https://example.org/diagram.png"))).toBe("img");
		expect(classifyUrl(new URL("https://example.org/main.c"))).toBe("code");
		expect(classifyUrl(new URL("https://example.org/demo.mp4"))).toBe("video");
		expect(classifyUrl(new URL("https://www.youtube.com/watch?v=abc123"))).toBe("video");
		expect(classifyUrl(new URL("https://example.org/course/view.php?id=1"))).toBe("web");
		expect(classifyUrl(new URL("https://example.org/download"), "application/pdf")).toBe("doc");
		expect(classifyUrl(new URL("https://example.org/raw.py"), "text/plain")).toBe("code");

		expect(classifyPath("notes/page.md", "https://www.youtube.com/watch?v=abc123")).toBe("video");
		expect(classifyPath("notes/page.md", "https://moodle.vut.cz/course")).toBe("web");
		expect(classifyPath("notes/local.md", null)).toBe("doc");
		expect(classifyPath("files/slides.pdf", null)).toBe("doc");
	});
});

describe("generic crawler, single-node import, and graph/inspector removal", () => {
	const routes: Record<string, RouteReply> = {
		"/course/": {
			contentType: "text/html; charset=utf-8",
			body: `<html><head><title>Course Start</title></head><body><main>
				<h1>Course Start</h1>
				<a href="/course/week1.html">Week 1</a>
				<a href="/course/slides.pdf">Slides PDF</a>
				<a href="/course/main.c">Starter Code</a>
				<img src="/course/diagram.png" alt="Diagram" />
				<a href="/course/lecture.mp4">Lecture Video</a>
				<a href="/other/outside.html">Outside Prefix</a>
			</main></body></html>`,
		},
		"/course/week1.html": {
			contentType: "text/html; charset=utf-8",
			body: `<html><head><title>Week 1</title></head><body><main>
				<h1>Week 1</h1>
				<a href="/course/deep.html">Deep Page</a>
				<a href="/course/handout.docx">Handout DOCX</a>
			</main></body></html>`,
		},
		"/course/deep.html": {
			contentType: "text/html; charset=utf-8",
			body: `<html><head><title>Deep Page</title></head><body><main>
				<h1>Deep Page</h1>
				<a href="/course/leaf.pptx">Leaf PPTX</a>
			</main></body></html>`,
		},
		"/other/outside.html": {
			contentType: "text/html; charset=utf-8",
			body: `<html><head><title>Outside Prefix</title></head><body><main>
				<h1>Outside Prefix</h1>
				<a href="/other/extra.pdf">Extra PDF</a>
			</main></body></html>`,
		},
		"/course/slides.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%slides\n" },
		"/course/main.c": { contentType: "text/plain", body: "int main(void) { return 0; }\n" },
		"/course/diagram.png": { contentType: "image/png", body: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
		"/course/lecture.mp4": { contentType: "video/mp4", body: Buffer.from("fake-mp4") },
		"/course/handout.docx": {
			contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			body: Buffer.from("fake-docx"),
		},
		"/course/leaf.pptx": {
			contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
			body: Buffer.from("fake-pptx"),
		},
		"/other/extra.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%extra\n" },
	};

	it("crawls up to depth, enforces allowUrls & allowTypes, records gray [[links]], and imports gray nodes on demand", async () => {
		const { origin, port, hits } = await startRouteServer(routes);
		const root = tempWorkspace();
		const dest = path.join(root, "2026-2027", "winter", "IAL");
		const s = makeSession(origin, port);
		const st = stage();
		const sink = new RecordingSink();

		// Depth 1, allowUrls restricted to /course, allowTypes enables doc + web + code (img & video disabled).
		const limits = {
			...newLimits(1, 5n),
			allowUrls: ["127.0.0.1/course"],
			allowTypes: ["doc", "web", "code"] as ("doc" | "web" | "code")[],
		};
		await crawlGenericWith(s, `${origin}/course/`, dest, "IAL", "Algorithms", limits, st, sink);

		const engine = new Engine({ root });
		const afterCrawl = await engine.listItems("2026-2027/winter", "IAL");

		// Imported at depth 0..1: start page, week1, slides.pdf, main.c.
		const importedUrls = afterCrawl.items.map((i) => i.source_url).sort();
		expect(importedUrls).toEqual([
			`${origin}/course/`,
			`${origin}/course/main.c`,
			`${origin}/course/slides.pdf`,
			`${origin}/course/week1.html`,
		]);

		// Verify node_type and parent hierarchy.
		const startItem = afterCrawl.items.find((i) => i.source_url === `${origin}/course/`)!;
		const week1Item = afterCrawl.items.find((i) => i.source_url === `${origin}/course/week1.html`)!;
		const slidesItem = afterCrawl.items.find((i) => i.source_url === `${origin}/course/slides.pdf`)!;
		const codeItem = afterCrawl.items.find((i) => i.source_url === `${origin}/course/main.c`)!;
		expect(startItem.node_type).toBe("web");
		expect(startItem.parent ?? null).toBeNull();
		expect(week1Item.parent).toBe(startItem.id);
		expect(slidesItem.node_type).toBe("doc");
		expect(slidesItem.parent).toBe(startItem.id);
		expect(codeItem.node_type).toBe("code");
		expect(codeItem.parent).toBe(startItem.id);

		// Disabled types (img, video) and outside-prefix URL were NEVER fetched!
		expect(hits).not.toContain("/course/diagram.png");
		expect(hits).not.toContain("/course/lecture.mp4");
		expect(hits).not.toContain("/other/outside.html");
		// Out-of-depth links from week1 were NEVER fetched either!
		expect(hits).not.toContain("/course/deep.html");
		expect(hits).not.toContain("/course/handout.docx");

		// All 5 unfetched links are stored in [[links]] as gray nodes with accurate type & reason.
		const linkByUrl = new Map((afterCrawl.links ?? []).map((l) => [l.url, l]));
		expect(linkByUrl.get(`${origin}/course/diagram.png`)).toMatchObject({ type: "img", parent: startItem.id, reason: "filtered" });
		expect(linkByUrl.get(`${origin}/course/lecture.mp4`)).toMatchObject({ type: "video", parent: startItem.id, reason: "filtered" });
		expect(linkByUrl.get(`${origin}/other/outside.html`)).toMatchObject({ type: "web", parent: startItem.id, reason: "filtered" });
		expect(linkByUrl.get(`${origin}/course/deep.html`)).toMatchObject({ type: "web", parent: week1Item.id, reason: "out_of_range" });
		expect(linkByUrl.get(`${origin}/course/handout.docx`)).toMatchObject({ type: "doc", parent: week1Item.id, reason: "out_of_range" });

		// Second-click import on an out-of-range gray web node (`deep.html`): imports it AND adds its child (`leaf.pptx`) to [[links]].
		await importSingleNodeWith(s, dest, `${origin}/course/deep.html`, null, limits, st, new RecordingSink());
		const afterDeep = await engine.listItems("2026-2027/winter", "IAL");
		const deepItem = afterDeep.items.find((i) => i.source_url === `${origin}/course/deep.html`);
		expect(deepItem).toBeDefined();
		expect(deepItem!.parent).toBe(week1Item.id);
		expect(deepItem!.node_type).toBe("web");
		// Promoted link removed from [[links]]; child leaf.pptx added under deepItem.
		expect((afterDeep.links ?? []).some((l) => l.url === `${origin}/course/deep.html`)).toBe(false);
		expect((afterDeep.links ?? []).find((l) => l.url === `${origin}/course/leaf.pptx`)).toMatchObject({
			type: "doc",
			parent: deepItem!.id,
			reason: "out_of_range",
		});

		// Second-click import on a filtered gray URL outside allowUrls (`outside.html`): overrides whitelist and adds its child (`extra.pdf`).
		await importSingleNodeWith(s, dest, `${origin}/other/outside.html`, null, limits, st, new RecordingSink());
		const afterOutside = await engine.listItems("2026-2027/winter", "IAL");
		const outsideItem = afterOutside.items.find((i) => i.source_url === `${origin}/other/outside.html`);
		expect(outsideItem).toBeDefined();
		expect(outsideItem!.parent).toBe(startItem.id);
		expect((afterOutside.links ?? []).find((l) => l.url === `${origin}/other/extra.pdf`)).toMatchObject({
			type: "doc",
			parent: outsideItem!.id,
			reason: "filtered",
		});

		// Second-click import on a filtered gray image (`diagram.png`): overrides allowTypes and downloads the file.
		await importSingleNodeWith(s, dest, `${origin}/course/diagram.png`, null, limits, st, new RecordingSink());
		const afterImg = await engine.listItems("2026-2027/winter", "IAL");
		const imgItem = afterImg.items.find((i) => i.source_url === `${origin}/course/diagram.png`);
		expect(imgItem).toBeDefined();
		expect(imgItem!.node_type).toBe("img");
		expect(imgItem!.path).not.toBeNull();
		expect(fs.existsSync(path.join(dest, imgItem!.path!))).toBe(true);
	});

	it("deleteNode leaves a link and drops all descendants; removeItem replaces item and first children with links and drops grandchildren+", async () => {
		const { origin, port } = await startRouteServer(routes);
		const root = tempWorkspace();
		const dest = path.join(root, "2026-2027", "winter", "IAL");
		const s = makeSession(origin, port);
		const st = stage();

		// Crawl at depth 2 with all types allowed on /course so we have:
		// start -> week1 -> deep (-> leaf.pptx link) & handout.docx
		const limits = { ...newLimits(2, 5n), allowUrls: ["127.0.0.1/course"] };
		await crawlGenericWith(s, `${origin}/course/`, dest, "IAL", "Algorithms", limits, st, new RecordingSink());

		const engine = new Engine({ root });
		const before = await engine.listItems("2026-2027/winter", "IAL");
		const startItem = before.items.find((i) => i.source_url === `${origin}/course/`)!;
		const week1Item = before.items.find((i) => i.source_url === `${origin}/course/week1.html`)!;
		const deepItem = before.items.find((i) => i.source_url === `${origin}/course/deep.html`)!;
		const handoutItem = before.items.find((i) => i.source_url === `${origin}/course/handout.docx`)!;
		expect(deepItem.parent).toBe(week1Item.id);
		expect(handoutItem.parent).toBe(week1Item.id);
		expect((before.links ?? []).some((l) => l.url === `${origin}/course/leaf.pptx` && l.parent === deepItem.id)).toBe(true);

		const week1File = path.join(dest, week1Item.path!);
		const deepFile = path.join(dest, deepItem.path!);
		const handoutFile = path.join(dest, handoutItem.path!);
		expect(fs.existsSync(week1File)).toBe(true);
		expect(fs.existsSync(deepFile)).toBe(true);
		expect(fs.existsSync(handoutFile)).toBe(true);

		// 1. Inspector removal (`removeItem`) on week1:
		//    - week1, deep, handout files are deleted
		//    - grandchild link (leaf.pptx) is deleted completely
		//    - week1 AND its first children (deep, handout) become `link` nodes, with child links parented to week1's new link
		const removed = await engine.removeItem("2026-2027/winter", "IAL", week1Item.id!);
		expect(removed.removed_items).toContain(week1Item.id);
		expect(removed.removed_items).toContain(deepItem.id);
		expect(removed.removed_items).toContain(handoutItem.id);
		expect(removed.created_links).toHaveLength(3);
		expect(fs.existsSync(week1File)).toBe(false);
		expect(fs.existsSync(deepFile)).toBe(false);
		expect(fs.existsSync(handoutFile)).toBe(false);

		const afterRemove = await engine.listItems("2026-2027/winter", "IAL");
		expect(afterRemove.items.some((i) => i.id === week1Item.id || i.id === deepItem.id || i.id === handoutItem.id)).toBe(false);
		// Grandchild leaf.pptx is gone.
		expect((afterRemove.links ?? []).some((l) => l.url === `${origin}/course/leaf.pptx`)).toBe(false);
		// week1 + its 2 direct children are now `link`-type gray nodes.
		const week1Link = (afterRemove.links ?? []).find((l) => l.url === `${origin}/course/week1.html`);
		const deepLink = (afterRemove.links ?? []).find((l) => l.url === `${origin}/course/deep.html`);
		const handoutLink = (afterRemove.links ?? []).find((l) => l.url === `${origin}/course/handout.docx`);
		expect(week1Link).toMatchObject({ type: "link", parent: startItem.id, reason: "deleted" });
		expect(deepLink).toMatchObject({ type: "link", parent: week1Link!.id, reason: "deleted" });
		expect(handoutLink).toMatchObject({ type: "link", parent: week1Link!.id, reason: "deleted" });

		// 2. Removing an existing link from Inspector (`removeItem` on deepLink) deletes that link completely.
		const removedLink = await engine.removeItem("2026-2027/winter", "IAL", deepLink!.id);
		expect(removedLink.removed_links).toEqual([deepLink!.id]);
		const afterLinkRemove = await engine.listItems("2026-2027/winter", "IAL");
		expect((afterLinkRemove.links ?? []).some((l) => l.id === deepLink!.id)).toBe(false);

		// 3. Graph deletion (`deleteNode`) on startItem:
		//    - deletes startItem, ALL remaining child items & links (including slides.pdf, main.c, week1Link, handoutLink, etc.)
		//    - leaves ONLY a single `link`-type gray node for startItem (`link remains, childs gone`).
		const deleted = await engine.deleteNode("2026-2027/winter", "IAL", startItem.id!);
		expect(deleted.link_id).not.toBeNull();
		const afterDelete = await engine.listItems("2026-2027/winter", "IAL");
		expect(afterDelete.items).toHaveLength(0);
		expect(afterDelete.links).toEqual([
			{
				id: deleted.link_id!,
				url: `${origin}/course/`,
				title: "Course Start",
				type: "link",
				parent: null,
				reason: "deleted",
			},
		]);
	});
});

describe("multithreaded & concurrent fast crawl", () => {
	it("fetches sibling pages concurrently over a pooled session while preserving deterministic BFS order", async () => {
		const pageCount = 6;
		const rootLinks = Array.from({ length: pageCount }, (_, i) => `<a href="/course/p${i + 1}.html">Page ${i + 1}</a>`).join("");
		let inFlight = 0;
		let maxInFlight = 0;

		const server = http.createServer((req, res) => {
			const url = req.url ?? "/";
			if (url === "/course/") {
				const body = `<html><head><title>Hub</title></head><body><main><h1>Hub</h1>${rootLinks}</main></body></html>`;
				res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": String(Buffer.byteLength(body)) });
				res.end(body);
				return;
			}
			const match = /^\/course\/p(\d+)\.html$/.exec(url);
			if (match) {
				const idx = Number(match[1]);
				inFlight += 1;
				maxInFlight = Math.max(maxInFlight, inFlight);
				// Invert delays so p6 returns fastest and p1 slowest, testing deterministic ordering under concurrency.
				const delayMs = (pageCount - idx + 1) * 20;
				setTimeout(() => {
					inFlight -= 1;
					const body = `<html><head><title>Page ${idx}</title></head><body><main><h1>Page ${idx}</h1><p>Content ${idx}</p></main></body></html>`;
					res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": String(Buffer.byteLength(body)) });
					res.end(body);
				}, delayMs);
				return;
			}
			res.writeHead(404);
			res.end("not found");
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as { port: number }).port;
		onCleanup(() => new Promise<void>((resolve) => server.close(() => resolve())));
		const origin = `http://127.0.0.1:${port}`;

		const root = tempWorkspace();
		const dest = path.join(root, "2026-2027", "winter", "FAST");
		const s = makeSession(origin, port);
		const st = stage();
		const limits = {
			...newLimits(1, 5n),
			allowUrls: ["127.0.0.1/course"],
			concurrency: 6,
		};

		await crawlGenericWith(s, `${origin}/course/`, dest, "FAST", "Fast Crawl", limits, st, new RecordingSink());
		expect(maxInFlight).toBeGreaterThanOrEqual(4);

		const engine = new Engine({ root });
		const snap = await engine.listItems("2026-2027/winter", "FAST");
		expect(snap.items.map((i) => i.title)).toEqual(["Hub", "Page 1", "Page 2", "Page 3", "Page 4", "Page 5", "Page 6"]);
	});

	it("runs extractPageLinks and renderCrawlPair across real node:worker_threads when given the bundled CLI", async () => {
		const { CrawlWorkerPool } = await import("../src/import/worker-pool");
		const { extractPageLinks, renderCrawlPair } = await import("../src/import/crawl-parse");
		const cliScript = path.resolve(__dirname, "../../cli/dist/cli.mjs");
		expect(fs.existsSync(cliScript)).toBe(true);

		const pool = new CrawlWorkerPool({ maxWorkers: 2, workerScript: cliScript });
		try {
			expect(pool.isThreaded).toBe(true);
			const htmlA = `<html><head><title>Alpha</title></head><body><main><h1>Alpha</h1><a href="/doc.pdf">Slides</a></main></body></html>`;
			const htmlB = `<html><head><title>Beta</title></head><body><main><h1>Beta</h1><img src="/pic.png" alt="Pic" /></main></body></html>`;

			const [parsedA, parsedB] = await Promise.all([
				pool.extractPageLinks("https://example.org/a", "https://example.org/a", htmlA),
				pool.extractPageLinks("https://example.org/b", "https://example.org/b", htmlB),
			]);
			expect(pool.activeWorkerCount).toBe(2);
			expect(parsedA).toEqual(extractPageLinks("https://example.org/a", "https://example.org/a", htmlA));
			expect(parsedB).toEqual(extractPageLinks("https://example.org/b", "https://example.org/b", htmlB));

			const links = new Map<string, string>([["https://example.org/doc.pdf", "crawl/example.org/doc.pdf"]]);
			const input = {
				title: parsedA.title,
				url: parsedA.url,
				finalUrl: parsedA.base,
				content: parsedA.content,
				notePath: "crawl/example.org/a.md",
			};
			const threadedPair = await pool.renderCrawlPair(input, links);
			const localPair = renderCrawlPair(input, links);
			expect(threadedPair.upstream.equals(localPair.upstream)).toBe(true);
			expect(threadedPair.rendered.equals(localPair.rendered)).toBe(true);
		} finally {
			await pool.close();
		}
	});
});

