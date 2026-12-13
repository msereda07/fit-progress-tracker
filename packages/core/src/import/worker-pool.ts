// Multithreaded `node:worker_threads` pool for CPU-heavy crawl parsing and Markdown rendering.
// Automatically spawns real OS threads when running from the bundled CLI (`cli.mjs` / `fpt-cli.mjs`)
// or an explicit JS/MJS worker script, and transparently falls back to in-process execution in
// unbundled `.ts` test runners.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { extractPageLinks, type ParsedCrawlPage, type RenderCrawlInput, renderCrawlPair } from "./crawl-parse";
import type { WorkerRequest, WorkerResponse } from "./crawl-worker";
import type { LinkMap } from "./model";

export interface CrawlWorkerPoolOptions {
	/** Max worker threads to spawn; defaults to `clamp(2..8, availableParallelism)`. */
	maxWorkers?: number;
	/** Explicit JS/MJS script path that boots `runCrawlWorker()`. Auto-detected when omitted. */
	workerScript?: string | null;
}

interface PendingJob {
	request: WorkerRequest;
	resolve: (response: WorkerResponse) => void;
	reject: (error: Error) => void;
}

interface WorkerSlot {
	worker: Worker;
	busy: PendingJob | null;
}

function defaultThreadCount(): number {
	const cpus = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
	return Math.max(2, Math.min(8, cpus));
}

/** Auto-detects whether the current process is running from a bundled `.mjs`/`.js` CLI script that supports `__fptCrawlWorker`. */
function detectWorkerScript(): string | null {
	const candidate = process.argv[1];
	if (!candidate) return null;
	if (!/\.(?:mjs|js|cjs)$/i.test(candidate)) return null;
	const resolved = path.resolve(candidate);
	const base = path.basename(resolved).toLowerCase();
	if (base !== "cli.mjs" && base !== "fpt-cli.mjs") return null;
	try {
		return fs.statSync(resolved).isFile() ? resolved : null;
	} catch {
		return null;
	}
}

export class CrawlWorkerPool {
	private readonly maxWorkers: number;
	private readonly workerScript: string | null;
	private readonly slots: WorkerSlot[] = [];
	private readonly queue: PendingJob[] = [];
	private nextId = 1;
	private closed = false;
	private fallbackOnly = false;

	constructor(options: CrawlWorkerPoolOptions = {}) {
		this.maxWorkers = Math.max(1, options.maxWorkers ?? defaultThreadCount());
		this.workerScript = options.workerScript !== undefined ? options.workerScript : detectWorkerScript();
		if (this.workerScript === null) this.fallbackOnly = true;
	}

	/** True when real `node:worker_threads` workers are enabled for this pool. */
	get isThreaded(): boolean {
		return !this.fallbackOnly && this.workerScript !== null;
	}

	/** Number of worker threads currently spawned. */
	get activeWorkerCount(): number {
		return this.slots.length;
	}

	async extractPageLinks(url: string, base: string, html: string): Promise<ParsedCrawlPage> {
		if (this.fallbackOnly || this.closed) {
			return extractPageLinks(url, base, html);
		}
		const response = await this.dispatch({ id: this.nextId++, task: "extractPageLinks", url, base, html });
		if (!response.ok) throw new Error(response.error);
		if (response.task !== "extractPageLinks") throw new Error("unexpected worker response");
		return response.result;
	}

	async renderCrawlPair(
		page: RenderCrawlInput,
		links: LinkMap,
	): Promise<{ upstream: Buffer; rendered: Buffer }> {
		if (this.fallbackOnly || this.closed) {
			return renderCrawlPair(page, links);
		}
		const response = await this.dispatch({
			id: this.nextId++,
			task: "renderCrawlPair",
			title: page.title,
			url: page.url,
			finalUrl: page.finalUrl,
			content: page.content,
			notePath: page.notePath,
			sections: page.sections,
			links: [...links.entries()],
		});
		if (!response.ok) throw new Error(response.error);
		if (response.task !== "renderCrawlPair") throw new Error("unexpected worker response");
		return {
			upstream: Buffer.from(response.upstream.buffer, response.upstream.byteOffset, response.upstream.byteLength),
			rendered: Buffer.from(response.rendered.buffer, response.rendered.byteOffset, response.rendered.byteLength),
		};
	}

	private dispatch(request: WorkerRequest): Promise<WorkerResponse> {
		return new Promise<WorkerResponse>((resolve, reject) => {
			const job: PendingJob = { request, resolve, reject };
			const idle = this.slots.find((slot) => slot.busy === null);
			if (idle !== undefined) {
				this.assign(idle, job);
				return;
			}
			if (this.slots.length < this.maxWorkers && this.workerScript !== null) {
				const slot = this.spawnSlot(this.workerScript);
				if (slot !== null) {
					this.assign(slot, job);
					return;
				}
			}
			if (this.fallbackOnly) {
				this.runInProcess(job);
				return;
			}
			this.queue.push(job);
		});
	}

	private runInProcess(job: PendingJob): void {
		try {
			const req = job.request;
			if (req.task === "extractPageLinks") {
				job.resolve({ id: req.id, ok: true, task: "extractPageLinks", result: extractPageLinks(req.url, req.base, req.html) });
			} else {
				const { upstream, rendered } = renderCrawlPair(req, new Map(req.links));
				job.resolve({ id: req.id, ok: true, task: "renderCrawlPair", upstream, rendered });
			}
		} catch (error) {
			job.reject(error instanceof Error ? error : new Error(String(error)));
		}
	}

	private spawnSlot(scriptPath: string): WorkerSlot | null {
		let worker: Worker;
		try {
			worker = new Worker(pathToFileURL(scriptPath), {
				workerData: { __fptCrawlWorker: true },
				stdout: false,
				stderr: false,
			});
		} catch {
			this.fallbackOnly = true;
			return null;
		}
		const slot: WorkerSlot = { worker, busy: null };
		this.slots.push(slot);

		worker.on("message", (msg: WorkerResponse) => {
			const job = slot.busy;
			slot.busy = null;
			if (job !== null) job.resolve(msg);
			this.pump(slot);
		});

		worker.on("error", (error) => {
			this.dropSlot(slot, error instanceof Error ? error : new Error(String(error)));
		});

		worker.on("exit", (code) => {
			if (!this.closed && code !== 0) {
				this.dropSlot(slot, new Error(`crawl worker exited with code ${code}`));
			}
		});

		return slot;
	}

	private dropSlot(slot: WorkerSlot, error: Error): void {
		const idx = this.slots.indexOf(slot);
		if (idx >= 0) this.slots.splice(idx, 1);
		const job = slot.busy;
		slot.busy = null;
		if (job !== null) {
			if (this.slots.length === 0) {
				this.fallbackOnly = true;
				this.runInProcess(job);
				while (this.queue.length > 0) this.runInProcess(this.queue.shift()!);
				return;
			}
			job.reject(error);
		}
	}

	private assign(slot: WorkerSlot, job: PendingJob): void {
		slot.busy = job;
		slot.worker.postMessage(job.request);
	}

	private pump(slot: WorkerSlot): void {
		if (this.closed || slot.busy !== null) return;
		const next = this.queue.shift();
		if (next !== undefined) this.assign(slot, next);
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		const workers = this.slots.splice(0).map((s) => s.worker);
		while (this.queue.length > 0) {
			this.queue.shift()!.reject(new Error("worker pool closed"));
		}
		await Promise.all(workers.map((w) => w.terminate().catch(() => {})));
	}
}
