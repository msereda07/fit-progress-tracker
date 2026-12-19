import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { CookieJar } from "tough-cookie";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/engine";
import { crawlGenericWith, importSingleNodeWith, scanNodeWith } from "../src/import/crawl";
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

describe("tree layout, multi-link HTML sections, and depth-1 scanNodeWith", () => {
	const treeRoutes: Record<string, RouteReply> = {
		"/course/": {
			contentType: "text/html; charset=utf-8",
			body: `<html><head><title>Course Home</title></head><body><main>
				<h1>Course Home</h1>
				<h2>Lectures</h2>
				<p>Core lecture materials:</p>
				<a href="/course/lec1.pdf">Lecture 1</a>
				<a href="/course/week1.html">Week 1 Notes</a>
				<h2>Single Link Section</h2>
				<a href="/course/syllabus.pdf">Syllabus</a>
			</main></body></html>`,
		},
		"/course/week1.html": {
			contentType: "text/html; charset=utf-8",
			body: `<html><head><title>Week 1 Notes</title></head><body><main>
				<h1>Week 1 Notes</h1>
				<h2>Exercises</h2>
				<a href="/course/ex1.pdf">Exercise 1</a>
				<a href="/course/ex2.html">Exercise 2</a>
			</main></body></html>`,
		},
		"/course/ex2.html": {
			contentType: "text/html; charset=utf-8",
			body: `<html><head><title>Exercise 2</title></head><body><main>
				<h1>Exercise 2</h1>
				<h2>Starter Pack</h2>
				<a href="/course/starter.c">Starter Code</a>
				<a href="/course/lec1.pdf">Lecture 1 Again</a>
			</main></body></html>`,
		},
		"/course/lec1.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%lec1\n" },
		"/course/syllabus.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%syllabus\n" },
		"/course/ex1.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%ex1\n" },
		"/course/starter.c": { contentType: "text/plain", body: "int main(void) { return 0; }\n" },
	};

	it("writes a web-matching directory tree, creates section folders + anchor nodes only for multi-link sections, scans read-only, and cascades deletes", async () => {
		const { origin, port } = await startRouteServer(treeRoutes);
		const root = tempWorkspace();
		const dest = path.join(root, "2026-2027", "winter", "TREE");
		const s = makeSession(origin, port);
		const st = stage();

		// Crawl depth 1 so Course Home + Lectures (lec1.pdf, week1.html) + Syllabus are imported,
		// while week1.html's children (ex1.pdf, ex2.html) remain gray links.
		const limits = { ...newLimits(1, 5n), allowUrls: ["127.0.0.1/course"] };
		const report = await crawlGenericWith(s, `${origin}/course/`, dest, "TREE", "Tree Course", limits, st, new RecordingSink());

		const engine = new Engine({ root });
		const snap = await engine.listItems("2026-2027/winter", "TREE");

		const homeItem = snap.items.find((i) => i.source_url === `${origin}/course/`)!;
		const lec1Item = snap.items.find((i) => i.source_url === `${origin}/course/lec1.pdf`)!;
		const week1Item = snap.items.find((i) => i.source_url === `${origin}/course/week1.html`)!;
		const syllabusItem = snap.items.find((i) => i.source_url === `${origin}/course/syllabus.pdf`)!;

		// Root note lives at subject root; multi-link section children live under Lectures/; single-link child lives directly at root.
		expect(homeItem.path).toBe("Course Home.md");
		expect(lec1Item.path).toBe("Lectures/lec1.pdf");
		expect(week1Item.path).toBe("Lectures/Week 1 Notes.md");
		expect(syllabusItem.path).toBe("syllabus.pdf");
		for (const item of [homeItem, lec1Item, week1Item, syllabusItem]) {
			expect(fs.existsSync(path.join(dest, item.path!))).toBe(true);
		}

		// Multi-link headings ("Lectures" on Course Home, "Exercises" on Week 1 Notes) each create a page-section-* hub row;
		// single-link "Single Link Section" does NOT create a page-section-* hub row or folder.
		const pageSections = snap.sections.filter((sec) => sec.id.startsWith("page-section-"));
		expect(pageSections.map((s) => s.title)).toEqual(["Lectures", "Exercises"]);
		const lecturesSection = pageSections.find((s) => s.title === "Lectures")!;
		const exercisesSection = pageSections.find((s) => s.title === "Exercises")!;
		expect(lecturesSection.path).toBe("Lectures");
		expect(lecturesSection.parent_item).toBe(homeItem.id);
		expect(lecturesSection.found_in).toBe("Course Home.md");
		expect(lecturesSection.found_anchor).toMatch(/^sec-/);

		expect(exercisesSection.path).toBe("Lectures/Week 1 Notes/Exercises");
		expect(exercisesSection.parent_item).toBe(week1Item.id);
		expect(exercisesSection.found_in).toBe("Lectures/Week 1 Notes.md");
		expect(exercisesSection.found_anchor).toMatch(/^sec-/);

		// Children of Lectures point to the page-section hub; single-link child does not.
		expect(lec1Item.section).toBe(lecturesSection.id);
		expect(week1Item.section).toBe(lecturesSection.id);
		expect(syllabusItem.section).not.toBe(lecturesSection.id);
		expect(fs.existsSync(path.join(dest, "Single Link Section"))).toBe(false);
		// Gray links from Week 1's "Exercises" section are grouped under exercisesSection.
		const ex1Link = (snap.links ?? []).find((l) => l.url === `${origin}/course/ex1.pdf`);
		const ex2Link = (snap.links ?? []).find((l) => l.url === `${origin}/course/ex2.html`);
		expect(ex1Link?.parent).toBe(exercisesSection.id);
		expect(ex2Link?.parent).toBe(exercisesSection.id);

		// The anchor tag exists in the rendered markdown note so double-click can jump to that section.
		const homeMd = fs.readFileSync(path.join(dest, homeItem.path!), "utf8");
		expect(homeMd).toContain(`<a id="${lecturesSection.found_anchor!}"></a>`);
		const week1Md = fs.readFileSync(path.join(dest, week1Item.path!), "utf8");
		expect(week1Md).toContain(`<a id="${exercisesSection.found_anchor!}"></a>`);

		// Test read-only scanNodeWith on `ex2.html` (which is currently a gray link).
		// Snapshot manifest & disk tree before scan to prove scanNodeWith is strictly read-only.
		const manifestPath = report.manifest;
		const manifestBefore = fs.readFileSync(manifestPath, "utf8");
		const treeBefore = (fs.readdirSync(dest, { recursive: true }) as string[]).sort();
		const scanRes = await scanNodeWith(makeSession(origin, port), dest, `${origin}/course/ex2.html`, limits, stage(), new RecordingSink());
		expect(fs.readFileSync(manifestPath, "utf8")).toBe(manifestBefore);
		expect((fs.readdirSync(dest, { recursive: true }) as string[]).sort()).toEqual(treeBefore);

		expect(scanRes.kind).toBe("page");
		expect(scanRes.title).toBe("Exercise 2");
		// Starter Pack has 2 links (starter.c + lec1.pdf) -> reported as a multi-link section.
		expect(scanRes.sections).toHaveLength(1);
		expect(scanRes.sections[0]!.title).toBe("Starter Pack");
		expect(scanRes.sections[0]!.child_count).toBe(2);

		// starter.c is unseen (is_new: true, already_imported: false);
		// lec1.pdf is already imported (is_new: false, already_imported: true).
		const starterChild = scanRes.children.find((c) => c.url === `${origin}/course/starter.c`);
		const lec1Child = scanRes.children.find((c) => c.url === `${origin}/course/lec1.pdf`);
		expect(starterChild).toMatchObject({ type: "code", is_new: true, already_imported: false });
		expect(lec1Child).toMatchObject({ type: "doc", is_new: false, already_imported: true });
		expect(scanRes.new_count).toBe(1);

		// Now actually import `ex1.pdf` (letting parent auto-resolve from its [[links]] parent = exercisesSection)
		// and verify it lands inside `Lectures/Week 1 Notes/Exercises/ex1.pdf` (full tree + section hierarchy).
		await importSingleNodeWith(makeSession(origin, port), dest, `${origin}/course/ex1.pdf`, null, limits, stage(), new RecordingSink());
		const afterEx1 = await engine.listItems("2026-2027/winter", "TREE");
		const ex1Item = afterEx1.items.find((i) => i.source_url === `${origin}/course/ex1.pdf`)!;
		expect(ex1Item.path).toBe("Lectures/Week 1 Notes/Exercises/ex1.pdf");
		expect(ex1Item.section).toBe(exercisesSection.id);
		expect(fs.existsSync(path.join(dest, ex1Item.path!))).toBe(true);

		// Deleting `homeItem` cascades cleanly through page-section-* rows and all descendant files.
		const deleted = await engine.deleteNode("2026-2027/winter", "TREE", homeItem.id!);
		expect(deleted.link_id).not.toBeNull();
		const afterDelete = await engine.listItems("2026-2027/winter", "TREE");
		expect(afterDelete.items).toHaveLength(0);
		expect(afterDelete.sections.some((sec) => sec.id.startsWith("page-section-"))).toBe(false);
		expect(fs.existsSync(path.join(dest, "Lectures", "Week 1 Notes", "Exercises", "ex1.pdf"))).toBe(false);
		expect(fs.existsSync(path.join(dest, "Course Home.md"))).toBe(false);
	});

	it("extracts real Moodle and HTML section names for folders instead of bare 1-2-3 headings", async () => {
		const moodleRoutes: Record<string, RouteReply> = {
			"/course/view.php?id=42": {
				contentType: "text/html; charset=utf-8",
				body: `<html><head><title>Course: Algorithms (IAL)</title></head><body>
					<header class="page-header-headings"><h1>Algorithms (IAL)</h1></header>
					<div id="region-main">
						<ul class="topics">
							<li class="section course-section main" data-for="section" data-sectionname="Obecné informace">
								<div class="content">
									<ul class="section">
										<li class="activity"><h3>Inner activity heading should not rename section</h3><a href="/course/sylabus.pdf">Sylabus</a></li>
										<li class="activity"><a href="/course/rules.pdf">Rules</a></li>
									</ul>
								</div>
							</li>
							<li class="section course-section main" data-for="section" data-sectionname="2">
								<h3 class="sectionname">2 <span class="accesshide">Section</span></h3>
								<div class="summarytext"><p>Dynamic Programming &amp; Trees</p></div>
								<div class="content">
									<a href="/course/dp1.pdf">DP Slides</a>
									<a href="/course/dp2.pdf">Tree Notes</a>
								</div>
							</li>
							<section>
								<h2>3</h2>
								<p>Graph Algorithms</p>
								<a href="/course/bfs.pdf">BFS</a>
								<a href="/course/dfs.pdf">DFS</a>
							</section>
						</ul>
					</div>
				</body></html>`,
			},
			"/course/sylabus.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%syl\n" },
			"/course/rules.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%rul\n" },
			"/course/dp1.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%dp1\n" },
			"/course/dp2.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%dp2\n" },
			"/course/bfs.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%bfs\n" },
			"/course/dfs.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%dfs\n" },
		};
		const { origin, port } = await startRouteServer(moodleRoutes);
		const root = tempWorkspace();
		const dest = path.join(root, "2026-2027", "winter", "IAL");
		const limits = {
			...newLimits(1, 5n),
			allowUrls: ["127.0.0.1/course"],
			allowTypes: ["doc", "web"] as ("doc" | "web")[],
		};

		await crawlGenericWith(makeSession(origin, port), `${origin}/course/view.php?id=42`, dest, "IAL", "Algorithms", limits, stage(), new RecordingSink());

		const engine = new Engine({ root });
		const snap = await engine.listItems("2026-2027/winter", "IAL");
		const rootItem = snap.items.find((i) => i.source_url === `${origin}/course/view.php?id=42`)!;
		// Page title came from `.page-header-headings h1`, NOT from inner `<h2>3</h2>`.
		expect(rootItem.title).toBe("Algorithms (IAL)");

		const pageSections = snap.sections.filter((sec) => sec.id.startsWith("page-section-"));
		const titles = pageSections.map((s) => s.title);
		expect(titles).toEqual([
			"Obecné informace",
			"2 - Dynamic Programming & Trees",
			"3 - Graph Algorithms",
		]);
		// None of the folders are bare numeric "1", "2", or "3".
		for (const sec of pageSections) {
			expect(sec.path).not.toMatch(/^\d+$/);
		}
		const sylabus = snap.items.find((i) => i.source_url === `${origin}/course/sylabus.pdf`)!;
		const dp1 = snap.items.find((i) => i.source_url === `${origin}/course/dp1.pdf`)!;
		const bfs = snap.items.find((i) => i.source_url === `${origin}/course/bfs.pdf`)!;
		expect(sylabus.path).toBe("Obecné informace/sylabus.pdf");
		expect(dp1.path).toBe("2 - Dynamic Programming & Trees/dp1.pdf");
		expect(bfs.path).toBe("3 - Graph Algorithms/bfs.pdf");
		expect(fs.existsSync(path.join(dest, sylabus.path!))).toBe(true);
		expect(fs.existsSync(path.join(dest, dp1.path!))).toBe(true);
		expect(fs.existsSync(path.join(dest, bfs.path!))).toBe(true);
	});

	it("uses actual filenames for crawled files instead of repeated link text / crawl-file IDs, and supports cleanNames", async () => {
		const moodleLikeRoutes: Record<string, RouteReply> = {
			"/course/": {
				contentType: "text/html; charset=utf-8",
				body: `<html><head><title>Kurz: Algoritmy (IAL) | E-LEARNING VUT</title></head><body><main>
					<h1>Kurz: Algoritmy (IAL) | E-LEARNING VUT</h1>
					<h2>01_Prednasky_Uvod</h2>
					<a href="/course/files/01_2026_Uvod_a_slozitost.pdf">pdf</a>
					<a href="/course/files/02_2026_ADT_seznamy.pdf">pdf</a>
					<a href="/course/files/Lecture%2003--Trees_v1.2.pdf">pdf</a>
					<a href="/course/a/slides.pdf">PDF</a>
					<a href="/course/b/slides.pdf">PDF</a>
					<a href="/course/deep/04_2026_Stromy.pdf">pdf</a>
				</main></body></html>`,
			},
			"/course/files/01_2026_Uvod_a_slozitost.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%1\n" },
			"/course/files/02_2026_ADT_seznamy.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%2\n" },
			"/course/files/Lecture%2003--Trees_v1.2.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%3\n" },
			"/course/a/slides.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%a\n" },
			"/course/b/slides.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%b\n" },
			"/course/deep/04_2026_Stromy.pdf": { contentType: "application/pdf", body: "%PDF-1.4\n%4\n" },
		};
		const { origin, port } = await startRouteServer(moodleLikeRoutes);

		// 1. Default fetch (cleanNames: false): real filenames used, duplicates get `(2)` (never `crawl-file-*`).
		const rawRoot = tempWorkspace();
		const rawDest = path.join(rawRoot, "2026-2027", "winter", "IAL");
		const rawLimits = {
			...newLimits(1, 5n),
			allowUrls: ["127.0.0.1/course/files", "127.0.0.1/course/a", "127.0.0.1/course/b"],
		};
		await crawlGenericWith(makeSession(origin, port), `${origin}/course/`, rawDest, "IAL", null, rawLimits, stage(), new RecordingSink());
		const rawSnap = await new Engine({ root: rawRoot }).listItems("2026-2027/winter", "IAL");
		const rawTitles = rawSnap.items.filter((i) => i.kind === "file").map((i) => i.title);
		expect(rawTitles).toEqual([
			"01_2026_Uvod_a_slozitost.pdf",
			"02_2026_ADT_seznamy.pdf",
			"Lecture 03--Trees_v1.2.pdf",
			"slides.pdf",
			"slides.pdf (2)",
		]);
		for (const item of rawSnap.items) {
			expect(item.title).not.toContain("crawl-file");
			expect(item.title).not.toContain("crawl-page");
		}
		// Unfetched filtered file link also uses real filename instead of "pdf".
		const rawLink = (rawSnap.links ?? []).find((l) => l.url.endsWith("04_2026_Stromy.pdf"));
		expect(rawLink?.title).toBe("04_2026_Stromy.pdf");

		// 2. Clean names on fetch (cleanNames: true): cleans file titles, disk filenames (keeping ext), page & section names.
		const cleanRoot = tempWorkspace();
		const cleanDest = path.join(cleanRoot, "2026-2027", "winter", "IAL");
		const cleanLimits = { ...rawLimits, cleanNames: true };
		await crawlGenericWith(makeSession(origin, port), `${origin}/course/`, cleanDest, "IAL", null, cleanLimits, stage(), new RecordingSink());
		const cleanSnap = await new Engine({ root: cleanRoot }).listItems("2026-2027/winter", "IAL");

		const rootPage = cleanSnap.items.find((i) => i.source_url === `${origin}/course/`)!;
		expect(rootPage.title).toBe("Algoritmy (IAL)");
		expect(rootPage.path).toBe("Algoritmy (IAL).md");

		const pageSec = cleanSnap.sections.find((s) => s.id.startsWith("page-section-"))!;
		expect(pageSec.title).toBe("01 Prednasky Uvod");
		expect(pageSec.path).toBe("01 Prednasky Uvod");
		// Anchor injection still matches the raw heading inside the rendered markdown.
		const rootMd = fs.readFileSync(path.join(cleanDest, rootPage.path!), "utf8");
		expect(rootMd).toContain(`<a id="${pageSec.found_anchor!}"></a>`);

		const cleanFiles = cleanSnap.items.filter((i) => i.kind === "file");
		expect(cleanFiles.map((i) => [i.title, i.path])).toEqual([
			["01 2026 Uvod a slozitost", "01 Prednasky Uvod/01 2026 Uvod a slozitost.pdf"],
			["02 2026 ADT seznamy", "01 Prednasky Uvod/02 2026 ADT seznamy.pdf"],
			["Lecture 03 - Trees v1.2", "01 Prednasky Uvod/Lecture 03 - Trees v1.2.pdf"],
			["slides", "01 Prednasky Uvod/slides.pdf"],
			["slides (2)", "01 Prednasky Uvod/slides-2.pdf"],
		]);
		for (const f of cleanFiles) {
			expect(fs.existsSync(path.join(cleanDest, f.path!))).toBe(true);
		}
		const cleanLink = (cleanSnap.links ?? []).find((l) => l.url.endsWith("04_2026_Stromy.pdf"));
		expect(cleanLink?.title).toBe("04 2026 Stromy");
	});
});


