// A stand-in for the FIT Nextcloud share. Like the real link it would accept writes, so any method other than
// PROPFIND and GET fails the test.
import { createHash } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { expect } from "vitest";
import type { NextcloudShare } from "../src/net/nextcloud";
import { testShare } from "../src/net/testing";
import { onCleanup } from "./net-helpers";

export const TOKEN = "s3cretTokenAbc12";
const BASE = `/public.php/dav/files/${TOKEN}/`;

const hash = (text: string): string => createHash("md5").update(text).digest("hex").slice(0, 13);
const xml = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

type Handler = (request: http.IncomingMessage, response: http.ServerResponse, path: string) => boolean | Promise<boolean>;

export class FakeNextcloud {
	/** File content by path in the share. */
	readonly files = new Map<string, string>();
	/** `METHOD path` of every request, in order. */
	readonly requests: string[] = [];
	/** Answers a request itself when it returns true. */
	handler: Handler = () => false;
	modified = "Tue, 05 May 2026 10:00:00 GMT";
	origin = "";

	static async start(files: Record<string, string>): Promise<FakeNextcloud> {
		const fake = new FakeNextcloud();
		for (const [path, content] of Object.entries(files)) fake.files.set(path, content);
		const server = http.createServer((request, response) => void fake.answer(request, response));
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		fake.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		onCleanup(async () => {
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
			expect(fake.requests.filter((r) => !/^(PROPFIND|GET) /.test(r))).toEqual([]);
		});
		return fake;
	}

	share(signal?: AbortSignal): NextcloudShare {
		const share = testShare(TOKEN, this.origin, signal);
		onCleanup(() => share.close());
		return share;
	}

	/** Requests since the last call. */
	take(): string[] {
		return this.requests.splice(0);
	}

	private async answer(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
		request.resume();
		const url = request.url ?? "";
		const path = decodeURIComponent(url.slice(BASE.length)).replace(/\/$/, "");
		this.requests.push(`${request.method} ${path}`);
		if (await this.handler(request, response, path)) return;
		if (!url.startsWith(BASE)) return void response.writeHead(404).end();
		if (request.method === "GET") {
			const content = this.files.get(path);
			return void (content === undefined ? response.writeHead(404).end() : response.writeHead(200).end(content));
		}
		const inside = [...this.files.keys()].filter((f) => path === "" || f.startsWith(`${path}/`));
		if (inside.length === 0) return void response.writeHead(404).end("<d:error/>");
		const names = new Set(inside.map((f) => f.slice(path === "" ? 0 : path.length + 1).split("/")[0] as string));
		const rows = [this.row(path), ...[...names].map((name) => this.row(path === "" ? name : `${path}/${name}`))];
		response.writeHead(207, { "content-type": "application/xml" }).end(multistatus(rows));
	}

	private row(path: string): string {
		const content = this.files.get(path);
		const href = BASE + path.split("/").map(encodeURIComponent).join("/");
		if (content !== undefined) return entry(href, hash(content), content.length, false, this.modified);
		const inside = [...this.files].filter(([f]) => path === "" || f.startsWith(`${path}/`));
		const size = inside.reduce((sum, [, c]) => sum + Buffer.byteLength(c), 0);
		return entry(href.endsWith("/") ? href : `${href}/`, hash(JSON.stringify(inside)), size, true, this.modified);
	}
}

export function entry(href: string, etag: string, size: number, folder: boolean, modified = ""): string {
	return (
		`<d:response><d:href>${xml(href)}</d:href><d:propstat><d:prop><d:resourcetype>${folder ? "<d:collection/>" : ""}</d:resourcetype>` +
		`<d:getetag>&quot;${etag}&quot;</d:getetag><d:getlastmodified>${modified}</d:getlastmodified><oc:size>${size}</oc:size>` +
		`${folder ? "" : `<d:getcontentlength>${size}</d:getcontentlength>`}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>` +
		`${folder ? "<d:propstat><d:prop><d:getcontentlength/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>" : ""}</d:response>`
	);
}

export const multistatus = (rows: readonly string[]): string =>
	`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${rows.join("")}</d:multistatus>`;
