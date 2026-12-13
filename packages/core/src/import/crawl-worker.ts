// Worker-thread loop for multithreaded HTML parsing and Markdown rendering during crawls.
// Invoked from `packages/cli/src/cli.ts` when spawned with `{ workerData: { __fptCrawlWorker: true } }`.

import { parentPort } from "node:worker_threads";
import { type ExtractedSection, extractPageLinks, type ParsedCrawlPage, renderCrawlPair } from "./crawl-parse";

export type WorkerRequest =
	| { id: number; task: "extractPageLinks"; url: string; base: string; html: string }
	| {
			id: number;
			task: "renderCrawlPair";
			title: string;
			url: string;
			finalUrl: string;
			content: string;
			notePath: string;
			sections?: readonly ExtractedSection[];
			links: [string, string][];
	  };

export type WorkerResponse =
	| { id: number; ok: true; task: "extractPageLinks"; result: ParsedCrawlPage }
	| { id: number; ok: true; task: "renderCrawlPair"; upstream: Uint8Array; rendered: Uint8Array }
	| { id: number; ok: false; error: string };

/** Copies a Node Buffer view onto an owned, transferable ArrayBuffer slice. */
function transferableCopy(buf: Buffer): Uint8Array<ArrayBuffer> {
	const ab = new ArrayBuffer(buf.byteLength);
	const copy = new Uint8Array(ab);
	copy.set(buf);
	return copy;
}

export function runCrawlWorker(): void {
	const port = parentPort;
	if (!port) return;
	port.on("message", (msg: WorkerRequest) => {
		try {
			if (msg.task === "extractPageLinks") {
				const result = extractPageLinks(msg.url, msg.base, msg.html);
				const response: WorkerResponse = { id: msg.id, ok: true, task: "extractPageLinks", result };
				port.postMessage(response);
			} else if (msg.task === "renderCrawlPair") {
				const linkMap = new Map<string, string>(msg.links);
				const { upstream, rendered } = renderCrawlPair(
					{
						title: msg.title,
						url: msg.url,
						finalUrl: msg.finalUrl,
						content: msg.content,
						notePath: msg.notePath,
						sections: msg.sections,
					},
					linkMap,
				);
				const up = transferableCopy(upstream);
				const ren = transferableCopy(rendered);
				const response: WorkerResponse = { id: msg.id, ok: true, task: "renderCrawlPair", upstream: up, rendered: ren };
				port.postMessage(response, [up.buffer, ren.buffer]);
			}
		} catch (error) {
			const response: WorkerResponse = {
				id: msg.id,
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			};
			port.postMessage(response);
		}
	});
}
