import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { deflateRawSync } from "zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_COUNTED_BYTES, PageCounts, ratingFromPages, textPages } from "../src/page-count";

/** A zip file with `files`, as Office writes them: deflated, with a central directory. */
function zip(files: Record<string, string>): Buffer {
	const parts: Buffer[] = [];
	const directory: Buffer[] = [];
	let offset = 0;
	for (const [name, text] of Object.entries(files)) {
		const data = deflateRawSync(Buffer.from(text));
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(8, 8);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt16LE(name.length, 26);
		const entry = Buffer.alloc(46);
		entry.writeUInt32LE(0x02014b50, 0);
		entry.writeUInt16LE(8, 10);
		entry.writeUInt32LE(data.length, 20);
		entry.writeUInt16LE(name.length, 28);
		entry.writeUInt32LE(offset, 42);
		parts.push(local, Buffer.from(name), data);
		directory.push(entry, Buffer.from(name));
		offset += 30 + name.length + data.length;
	}
	const list = Buffer.concat(directory);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt32LE(list.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...parts, list, end]);
}

describe("estimates", () => {
	it("follows the pages, from 1 to 10", () => {
		expect([1, 10, 30, 50, 100, 200, 5000].map(ratingFromPages)).toEqual([1, 2, 4, 5, 7, 10, 10]);
	});

	it("counts text by characters, without its properties", () => {
		expect([textPages(""), textPages("# Ahoj"), textPages("č".repeat(1800)), textPages("a".repeat(1801))]).toEqual([null, 1, 1, 2]);
		expect(textPages(`---\ntags: ${"x".repeat(5000)}\n---\nshort`)).toBe(1);
		expect(textPages("---\ntags: x\n---")).toBeNull();
	});
});

describe("PageCounts", () => {
	let dir: string;
	let counts: PageCounts;
	const pdfPages = vi.fn(async (data: Uint8Array) => {
		const pages = Number(Buffer.from(data).toString());
		if (Number.isNaN(pages)) throw new Error("broken PDF");
		return pages;
	});
	const closePdfs = vi.fn();
	const open = () => new PageCounts({ cacheFile: join(dir, "cache.json"), base: dir, openPdfs: async () => ({ pages: pdfPages, close: closePdfs }) });
	const file = async (name: string, content: string | Buffer): Promise<string> => {
		await writeFile(join(dir, name), content);
		return join(dir, name);
	};

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "fit-tracker-pages-"));
		pdfPages.mockClear();
		closePdfs.mockClear();
		counts = open();
	});
	afterEach(() => rm(dir, { recursive: true, force: true }));

	it("counts documents, and gives no number to anything else or to a broken file", async () => {
		const app = (tag: string, count: number) => ({ "docProps/app.xml": `<Properties><${tag}>${count}</${tag}></Properties>` });
		const expected: [string, number | null][] = [
			[await file("a.PDF", "42"), 42],
			[await file("broken.pdf", "%PDF"), null],
			[await file("a.docx", zip(app("Pages", 12))), 12],
			[await file("a.pptx", zip(app("Slides", 33))), 33],
			[await file("exported.pptx", zip({ "ppt/slides/slide1.xml": "x", "ppt/slides/slide2.xml": "x", "ppt/slides/_rels/slide1.xml.rels": "x" })), 2],
			[await file("broken.docx", zip(app("Pages", 12)).subarray(0, -1)), null],
			[await file("empty.docx", ""), null],
			[await file("encrypted.docx", Buffer.alloc(100_000, 0xd0)), null],
			[await file("a.md", "x".repeat(4000)), 3],
			[await file("a.txt", "x"), 1],
			[await file("a.png", "x"), null],
			[join(dir, "missing.pdf"), null],
		];
		const changes: boolean[] = [];
		await counts.count(expected.map(([path]) => path), undefined, (done) => changes.push(done));
		expect(expected.map(([path]) => [path, counts.total([path])])).toEqual(expected);
		expect(counts.total(expected.map(([path]) => path))).toBe(42 + 12 + 33 + 2 + 3 + 1);
		expect(changes).toEqual([true]);
	});

	it("counts a file once per version, also after a restart, and forgets one that is gone", async () => {
		const pdf = await file("a.pdf", "7");
		const bad = await file("bad.pdf", "x");
		await counts.count([pdf, bad, pdf]);
		counts = open();
		await counts.load();
		expect(counts.total([pdf])).toBe(7);
		await counts.count([pdf, bad]);
		expect([pdfPages.mock.calls.length, closePdfs.mock.calls.length]).toEqual([2, 1]);
		await writeFile(pdf, "9");
		await utimes(pdf, 1, 1);
		await counts.count([pdf, bad]);
		expect([counts.total([pdf]), pdfPages.mock.calls.length]).toEqual([9, 3]);
		await rm(pdf);
		await counts.count([pdf]);
		expect(counts.total([pdf])).toBeNull();
		expect(JSON.parse(await readFile(join(dir, "cache.json"), "utf8")).files).toEqual({ "bad.pdf": [1, expect.any(Number), null] });
		expect((await readdir(dir)).sort()).toEqual(["bad.pdf", "cache.json"]);
	});

	it("starts again from a damaged cache, does not read a huge file, and stops when it is told to", async () => {
		await file("cache.json", '{"v":1,"files":{"a.pdf":[1,"x",3],"b.pdf":null}}');
		const huge = await file("huge.pdf", "");
		const { truncate } = await import("fs/promises");
		await truncate(huge, MAX_COUNTED_BYTES + 1);
		await counts.count([huge]);
		expect(pdfPages).not.toHaveBeenCalled();
		const stopped = new AbortController();
		stopped.abort();
		const onChange = vi.fn();
		await counts.count([await file("a.pdf", "3")], stopped.signal, onChange);
		expect([counts.total([join(dir, "a.pdf")]), onChange.mock.calls.length]).toEqual([null, 0]);
	});
});
