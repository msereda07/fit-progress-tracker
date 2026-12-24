import { afterEach, describe, expect, it } from "vitest";
import { parseListing } from "../src/net/nextcloud";
import { matchFolders, shareToken } from "../src/shared/nextcloud";
import { onCleanup, runCleanups } from "./net-helpers";
import { entry, FakeNextcloud, multistatus, TOKEN } from "./nextcloud-server";

afterEach(runCleanups);

const messageOf = (run: Promise<unknown>): Promise<string> => run.then(() => "no error", (error: Error) => `${error.message}\n${error.stack}`);

describe("shareToken", () => {
	it("should_accept_only_the_fit_share_link", () => {
		expect(shareToken(`https://nextcloud.fit.vutbr.cz/s/${TOKEN}`)).toBe(TOKEN);
		expect(shareToken(` https://nextcloud.fit.vutbr.cz/s/${TOKEN}/?dir=/iss \n`)).toBe(TOKEN);
		for (const bad of [
			"",
			TOKEN,
			`http://nextcloud.fit.vutbr.cz/s/${TOKEN}`,
			`https://nextcloud.fit.vutbr.cz:444/s/${TOKEN}`,
			`https://nextcloud.fit.vutbr.cz.evil.example/s/${TOKEN}`,
			`https://nextcloud.fit.vutbr.cz@evil.example/s/${TOKEN}`,
			`https://user:pw@nextcloud.fit.vutbr.cz/s/${TOKEN}`,
			`https://nextcloud.fit.vutbr.cz/f/${TOKEN}`,
			"https://nextcloud.fit.vutbr.cz/s/a%2F..%2Fb",
		]) expect(shareToken(bad), bad).toBeNull();
	});
});

describe("matchFolders", () => {
	it("should_ignore_case_and_punctuation", () => {
		const names = ["iss", "kpo-z", "ial", "IAL", "issx"];
		expect(matchFolders("ISS", names)).toEqual(["iss"]);
		expect(matchFolders("KPOZ", names)).toEqual(["kpo-z"]);
		expect(matchFolders("IFJ", names)).toEqual([]);
		expect(matchFolders("IAL", names)).toEqual(["ial", "IAL"]);
	});
});

describe("NextcloudShare", () => {
	it("should_list_a_folder_and_download_a_file", async () => {
		const server = await FakeNextcloud.start({ "iss/1_a & b/Přednáška 1.pdf": "%PDF", "iss/read me.txt": "hello", "ial/x.txt": "x" });
		const share = server.share();
		const listing = await share.list("iss");
		expect(listing.size).toBe(9);
		expect(listing.etag).toMatch(/^"\w+"$/);
		expect(listing.entries).toEqual([
			{ name: "1_a & b", folder: true, etag: expect.any(String), size: 4, modified: "2026-05-05" },
			{ name: "read me.txt", folder: false, etag: expect.any(String), size: 5, modified: "2026-05-05" },
		]);
		const chunks: Buffer[] = [];
		await share.download("iss/1_a & b/Přednáška 1.pdf", (chunk) => void chunks.push(chunk));
		expect(Buffer.concat(chunks).toString()).toBe("%PDF");
	});

	it("should_reject_entries_that_are_not_direct_children", () => {
		const base = `/public.php/dav/files/${TOKEN}/`;
		const hrefs = ["iss/ok.pdf", "iss/../evil.pdf", "iss/%2e%2e", "iss/a%2Fb.pdf", "iss/a%5Cb.pdf", "iss/sub/deep.pdf", "ial/other.pdf", "iss/new%0Aline", "iss/%ff"];
		const rows = [entry(`${base}iss/`, "self", 0, true), ...hrefs.map((href) => entry(base + href, "e", 1, false)), entry("/etc/passwd", "e", 1, false)];
		const listing = parseListing(multistatus(rows), base, ["iss"]);
		expect(listing.entries.map((e) => e.name)).toEqual(["ok.pdf"]);
		expect(listing.rejected).toHaveLength(9);
		expect(listing.rejected.join()).not.toMatch(/[\u0000-\u001f]/);
		expect(() => parseListing("<html>login</html>", base, ["iss"])).toThrow("nextcloud: bad-listing");
	});

	it("should_refuse_redirects_and_never_name_the_token", async () => {
		const other = await FakeNextcloud.start({ "iss/a": "a" });
		const server = await FakeNextcloud.start({ "iss/a": "a" });
		server.handler = (_request, response) => {
			response.writeHead(302, { location: `${other.origin}/public.php/dav/files/${TOKEN}/` }).end();
			return true;
		};
		const message = await messageOf(server.share().list(""));
		expect(message).toContain("nextcloud: redirect-refused");
		expect(message).not.toContain(TOKEN);
		expect(other.requests).toEqual([]);
	});

	it("should_wait_as_told_by_a_busy_server_and_retry_once", async () => {
		const server = await FakeNextcloud.start({ "iss/a": "a" });
		let busy = 1;
		server.handler = (_request, response) => {
			if (busy-- <= 0) return false;
			response.writeHead(429, { "retry-after": "0" }).end();
			return true;
		};
		expect((await server.share().list("iss")).entries).toHaveLength(1);
		expect(server.take()).toHaveLength(2);
		busy = 9;
		expect(await messageOf(server.share().list("iss"))).toContain("nextcloud: busy");
		expect(server.take()).toHaveLength(2);
		server.handler = (_request, response) => {
			response.writeHead(503, { "retry-after": "86400" }).end();
			return true;
		};
		expect(await messageOf(server.share().list("iss"))).toContain("nextcloud: busy");
	});

	it("should_tell_a_dead_link_from_a_missing_folder", async () => {
		const server = await FakeNextcloud.start({ "iss/a": "a" });
		expect(await messageOf(server.share().list("nope"))).toContain("nextcloud: not-found");
		server.files.clear();
		expect(await messageOf(server.share().list(""))).toContain("nextcloud: link-refused");
	});

	it("should_report_a_lost_connection_and_a_cancel_without_the_token", async () => {
		const server = await FakeNextcloud.start({ "iss/a": "a" });
		server.handler = (request) => {
			request.socket.destroy();
			return true;
		};
		const lost = await messageOf(server.share().list("iss"));
		expect(lost).toContain("nextcloud: connect-failed");
		expect(lost).not.toContain(TOKEN);
		const controller = new AbortController();
		server.handler = () => {
			controller.abort();
			return true;
		};
		expect(await messageOf(server.share(controller.signal).list("iss"))).toContain("import: cancelled");
	});

	it("should_refuse_an_oversized_listing_and_an_unsafe_path", async () => {
		const server = await FakeNextcloud.start({ "iss/a": "a" });
		server.handler = (_request, response) => {
			response.writeHead(207);
			const chunk = Buffer.alloc(1024 * 1024, 32);
			const timer = setInterval(() => response.write(chunk), 1);
			onCleanup(() => clearInterval(timer));
			return true;
		};
		expect(await messageOf(server.share().list("iss"))).toContain("nextcloud: listing-too-large");
		server.take();
		expect(await messageOf(server.share().download("iss/../x", () => {}))).toContain("nextcloud: unsafe-path");
		expect(server.requests).toEqual([]);
	});
});
