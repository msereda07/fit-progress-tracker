// How many pages a document has, and the complexity that suggests while the user has not rated it. The estimate is
// never stored as a rating. Must not import "obsidian": it is unit-tested directly in Node.

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { inflateRawSync } from "node:zlib";

/** This many pages and more are complexity 10. */
export const PAGES_FOR_MAX_RATING = 200;
/** Characters on a page of Markdown or plain text: the Czech standard page (normostrana). */
export const CHARS_PER_PAGE = 1800;
/** A bigger file is not read, and gets no estimate. */
export const MAX_COUNTED_BYTES = 64 * 1024 * 1024;

const CONCURRENCY = 2;
/** New counts reach the graph in batches, at most this often. */
const BATCH_MS = 500;
const SAVE_EVERY_BATCHES = 20;

/** Complexity 1..10 of a document with `pages` pages. The square root keeps short documents apart: 10 -> 2, 50 -> 5, 100 -> 7. */
export function ratingFromPages(pages: number): number {
	return Math.min(10, Math.max(1, Math.round(10 * Math.sqrt(pages / PAGES_FOR_MAX_RATING))));
}

export const pagesText = (pages: number): string => `${pages} ${pages === 1 ? "page" : "pages"}`;

/** Pages of a Markdown or plain text, without its properties; null when it is empty. */
export function textPages(text: string): number | null {
	const chars = text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/, "").trim().length;
	return chars === 0 ? null : Math.ceil(chars / CHARS_PER_PAGE);
}

const ZIP_END = 0x06054b50;
const ZIP_ENTRY = 0x02014b50;
const ZIP_END_BYTES = 22;
const APP_XML_MAX = 1024 * 1024;

/** The page or slide count that Word and PowerPoint save in `docProps/app.xml`; for slides also their number in the file. */
async function officePages(path: string, size: number): Promise<number | null> {
	const file = await fs.promises.open(path, "r");
	try {
		const read = async (position: number, length: number): Promise<Buffer> => {
			if (position < 0 || length < 0 || position + length > size) throw new Error("not a zip file");
			const bytes = Buffer.alloc(length);
			await file.read(bytes, 0, length, position);
			return bytes;
		};
		// The end record is the last thing in the file, before a comment of at most 64 kB.
		const tail = await read(Math.max(0, size - ZIP_END_BYTES - 0xffff), Math.min(size, ZIP_END_BYTES + 0xffff));
		let end = tail.length - ZIP_END_BYTES;
		while (end >= 0 && tail.readUInt32LE(end) !== ZIP_END) end--;
		if (end < 0) return null;
		const entries = await read(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12));
		let slides = 0;
		for (let at = 0; at + 46 <= entries.length && entries.readUInt32LE(at) === ZIP_ENTRY; ) {
			const nameEnd = at + 46 + entries.readUInt16LE(at + 28);
			const name = entries.toString("utf8", at + 46, nameEnd);
			if (/^ppt\/slides\/[^/]+\.xml$/.test(name)) slides++;
			if (name === "docProps/app.xml") {
				const offset = entries.readUInt32LE(at + 42);
				const local = await read(offset, 30);
				const packed = await read(offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28), entries.readUInt32LE(at + 20));
				const xml = entries.readUInt16LE(at + 10) === 0 ? packed : inflateRawSync(packed, { maxOutputLength: APP_XML_MAX });
				const count = Number(/<(?:Slides|Pages)>(\d{1,6})</.exec(xml.toString("utf8"))?.[1] ?? 0);
				if (count > 0) return count;
			}
			at = nameEnd + entries.readUInt16LE(at + 30) + entries.readUInt16LE(at + 32);
		}
		return slides > 0 ? slides : null;
	} finally {
		await file.close();
	}
}

type PdfPages = (data: Uint8Array) => Promise<number>;

/** Reads PDF files until it is closed. */
export interface PdfReader {
	pages: PdfPages;
	close(): void;
}

/** Which files have pages; everything else (images, video, code, archives) gets no estimate. */
const COUNTERS: Readonly<Record<string, (path: string, size: number, pdfPages: PdfPages) => Promise<number | null>>> = {
	".pdf": async (path, _size, pdfPages) => pdfPages(await fs.promises.readFile(path)),
	".docx": officePages,
	".pptx": officePages,
	".md": async (path) => textPages(await fs.promises.readFile(path, "utf8")),
	".txt": async (path) => textPages(await fs.promises.readFile(path, "utf8")),
};

const counterOf = (path: string) => COUNTERS[nodePath.extname(path).toLowerCase()];

interface Counted {
	size: number;
	mtime: number;
	/** Null when the file has no usable count: it is broken, encrypted, empty or too big. */
	pages: number | null;
}

export interface PageCountsOptions {
	/** JSON file that keeps the counts, in a folder that exists. */
	cacheFile: string;
	/** Folder the paths in it are relative to. */
	base: string;
	/** Called when a count meets its first PDF; that whole count shares the reader, because starting one is slow. */
	openPdfs: () => Promise<PdfReader>;
}

/** Page counts of files on disk, counted once per version of a file (path, size and modification time). */
export class PageCounts {
	private readonly options: PageCountsOptions;
	private readonly counted = new Map<string, Counted>();
	private loading: Promise<void> | null = null;
	private unsaved = false;

	constructor(options: PageCountsOptions) {
		this.options = options;
	}

	/** Pages of all `paths` together, as far as they are known now; null when none is. */
	total(paths: readonly string[]): number | null {
		let sum: number | null = null;
		for (const path of paths) {
			const pages = this.counted.get(nodePath.resolve(path))?.pages ?? null;
			if (pages !== null) sum = (sum ?? 0) + pages;
		}
		return sum;
	}

	/** Reads the saved counts; a missing or damaged file only means counting again. */
	load(): Promise<void> {
		this.loading ??= (async () => {
			let saved: unknown;
			try {
				saved = JSON.parse(await fs.promises.readFile(this.options.cacheFile, "utf8"));
			} catch {
				return;
			}
			const files = (saved as { v?: unknown; files?: unknown } | null)?.v === 1 ? (saved as { files?: unknown }).files : null;
			if (typeof files !== "object" || files === null) return;
			for (const [name, entry] of Object.entries(files)) {
				if (!Array.isArray(entry)) continue;
				const [size, mtime, pages] = entry as unknown[];
				if (typeof size !== "number" || typeof mtime !== "number" || !(pages === null || (typeof pages === "number" && pages > 0))) continue;
				this.counted.set(nodePath.resolve(this.options.base, name), { size, mtime, pages });
			}
		})();
		return this.loading;
	}

	/**
	 * Counts the files that are new or changed, a few at a time. `onChange` is called while counts arrive, and with
	 * `true` once at the end when anything changed. Stops soon after `signal` is aborted.
	 */
	async count(paths: Iterable<string>, signal?: AbortSignal, onChange: (done: boolean) => void = () => {}): Promise<void> {
		await this.load();
		const queue = [...new Set([...paths].map((path) => nodePath.resolve(path)))].filter((path) => counterOf(path) !== undefined);
		let next = 0;
		let fresh = false;
		let changed = false;
		let batches = 0;
		let lastBatch = Date.now();
		let pdfs: Promise<PdfReader> | undefined;
		const pdfPages: PdfPages = async (data) => (await (pdfs ??= this.options.openPdfs())).pages(data);
		const worker = async (): Promise<void> => {
			while (next < queue.length && !signal?.aborted) {
				if (await this.countFile(queue[next++]!, pdfPages)) fresh = changed = true;
				if (!fresh || signal?.aborted || Date.now() - lastBatch < BATCH_MS) continue;
				fresh = false;
				lastBatch = Date.now();
				onChange(false);
				if (++batches % SAVE_EVERY_BATCHES === 0) await this.save();
			}
		};
		await Promise.all(Array.from({ length: CONCURRENCY }, worker));
		void pdfs?.then((reader) => reader.close(), () => {});
		await this.save();
		if (changed && !signal?.aborted) onChange(true);
	}

	/** True when the pages of the file are now others than before. */
	private async countFile(path: string, pdfPages: PdfPages): Promise<boolean> {
		const known = this.counted.get(path);
		const stat = await fs.promises.stat(path).catch(() => null);
		if (!stat?.isFile()) {
			if (!this.counted.delete(path)) return false;
			this.unsaved = true;
			return known?.pages !== null;
		}
		const { size } = stat;
		const mtime = Math.round(stat.mtimeMs);
		if (known?.size === size && known.mtime === mtime) return false;
		const pages = size > MAX_COUNTED_BYTES ? null : await counterOf(path)!(path, size, pdfPages).catch(() => null);
		this.counted.set(path, { size, mtime, pages });
		this.unsaved = true;
		return (known?.pages ?? null) !== pages;
	}

	private async save(): Promise<void> {
		if (!this.unsaved) return;
		this.unsaved = false;
		const files: Record<string, [number, number, number | null]> = {};
		for (const [path, { size, mtime, pages }] of this.counted) files[nodePath.relative(this.options.base, path)] = [size, mtime, pages];
		const temporary = `${this.options.cacheFile}.${randomUUID()}.tmp`;
		try {
			await fs.promises.writeFile(temporary, JSON.stringify({ v: 1, files }));
			await fs.promises.rename(temporary, this.options.cacheFile);
		} catch {
			// Only a cache: the pages are counted again next time.
			await fs.promises.rm(temporary, { force: true }).catch(() => {});
		}
	}
}
