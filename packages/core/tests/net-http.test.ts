import * as fs from "node:fs";
import { CookieJar } from "tough-cookie";
import { afterEach, describe, expect, it } from "vitest";
import {
	LiveError,
	MoodleSession,
	type Limits,
	newLimits,
	publicIp,
	resourceDownloadUrl,
	validatePublicAddresses,
	verifyFile,
} from "../src/net";
import { otherSiteCookieJar } from "../src/net/cookies";
import { file, fixture, reply, Server, session, silent, stage as makeStage, runCleanups } from "./net-helpers";

afterEach(runCleanups);

const limits = (): Limits => newLimits(1, 1n);
const pdf = (body = "%PDF-1.4\nfixture") => reply(200, "Content-Type: application/pdf\r\n", body, true);

async function failure(promise: Promise<unknown>): Promise<LiveError> {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(LiveError);
		return error as LiveError;
	}
	throw new Error("expected a LiveError");
}

describe("src/import/http.rs tests", () => {
	it("should_reject_non_public_and_mapped_addresses", () => {
		for (const ip of [
			"127.0.0.1",
			"10.0.0.1",
			"169.254.169.254",
			"100.64.0.1",
			"0.1.2.3",
			"224.0.0.1",
			"::1",
			"fc00::1",
			"fe80::1",
			"::ffff:127.0.0.1",
			"::127.0.0.1",
		]) {
			expect(publicIp(ip), ip).toBe(false);
		}
		for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) expect(publicIp(ip), ip).toBe(true);
		expect(() => validatePublicAddresses(["8.8.8.8", "127.0.0.1"])).toThrow(/^http: non-public-address$/);
		expect(() => validatePublicAddresses([])).toThrow(/^http: non-public-address$/);
		expect(() => validatePublicAddresses(["8.8.8.8", "1.1.1.1"])).not.toThrow();
	});

	it("should_verify_protected_pdf_with_anonymous_denial_and_clean_owned_stage", async () => {
		const server = await Server.start([pdf(), reply(403, "", "denied", true)]);
		const s = session(server);
		const stage = makeStage();
		const root = stage.root;
		const f = await s.download(file(server.url("/a.pdf")), stage, limits());
		expect(f.protectedMoodle).toBe(true);
		expect(f.bytes).toBe(16);
		expect(fs.readFileSync(f.path).subarray(0, 5).toString()).toBe("%PDF-");
		expect(f.stageRoot).toBe(root);
		expect(f.maxBytes).toBe(1024n * 1024n);
		expect(server.requests[0]).toContain("cookie: session=fixture-only");
		expect(server.requests[1]).not.toContain("cookie:");
		stage.cleanup();
		expect(fs.existsSync(root)).toBe(false);
		stage.cleanup();
	});

	it("should_not_claim_public_pdf_or_failed_control_is_protected", async () => {
		for (const control of [pdf("%PDF-1.4\npublic"), silent()]) {
			const server = await Server.start([pdf("%PDF-1.4\nfile"), control]);
			const s = session(server);
			const f = await s.download(file(server.url("/a.pdf")), makeStage(), limits());
			expect(f.protectedMoodle).toBe(false);
		}
	});

	it("should_switch_external_redirect_to_cookie_free_transport", async () => {
		const pub = await Server.start([pdf("%PDF-1.4\npublic")]);
		const origin = await Server.start([reply(302, `Location: ${pub.url("/a.pdf").href}\r\n`, "", true)]);
		const s = session(origin, pub);
		const f = await s.download(file(origin.url("/a.pdf")), makeStage(), limits());
		expect(f.protectedMoodle).toBe(false);
		for (const header of ["cookie:", "authorization:", "referer:"]) expect(pub.requests[0]).not.toContain(header);
	});

	it("should_not_report_external_access_denial_as_moodle_session_failure", async () => {
		for (const status of [401, 403]) {
			const pub = await Server.start([reply(status, "", "denied", true)]);
			const origin = await Server.start([reply(302, `Location: ${pub.url("/private.pdf").href}\r\n`, "", true)]);
			const s = session(origin, pub);
			const error = await failure(s.download(file(origin.url("/private.pdf")), makeStage(), limits()));
			expect([error.stage, error.code]).toEqual(["file", "denied"]);
			expect(pub.requests[0]).not.toContain("cookie:");
			expect(pub.requests[0]).not.toContain("authorization:");
		}
	});

	it("should_refuse_sso_redirect_and_redirect_loop_before_following", async () => {
		for (const [location, expected] of [
			["https://id.vut.cz/auth/common/oauth2/authorize?secret=not-logged", "expired"],
			["/a.pdf", "redirect-loop"],
		] as const) {
			const server = await Server.start([reply(303, `Location: ${location}\r\n`, "", true)]);
			const s = session(server);
			const error = await failure(s.download(file(server.url("/a.pdf")), makeStage(), limits()));
			expect(error.code).toBe(expected);
			expect(error.message).not.toContain("secret");
			expect(server.requests.length).toBe(1);
		}
	});

	it("should_download_pdf_from_validated_resource_viewer", async () => {
		const viewer =
			"<html><body id='page-mod-resource-view' class='cmid-12'><div id='region-main'><div class='resourceworkaround'><a href='/pluginfile.php/99/mod_resource/content/1/assignment.pdf' onclick=\"this.target='_blank'\">Assignment</a></div></div></body></html>";
		const server = await Server.start([
			reply(200, "Content-Type: text/html\r\n", viewer, true),
			pdf("%PDF-1.4\nok"),
			reply(403, "", "denied", true),
		]);
		const s = session(server);
		const downloaded = await s.download(file(server.url("/mod/resource/view.php?id=12")), makeStage(), limits());
		expect(downloaded.finalUrl.endsWith("/assignment.pdf")).toBe(true);
		expect(downloaded.protectedMoodle).toBe(true);
		expect(fs.readFileSync(downloaded.path).subarray(0, 5).toString()).toBe("%PDF-");
		expect(server.requests.length).toBe(3);
		expect(server.requests[1]).toContain("cookie: session=fixture-only");
	});

	it("should_send_fit_website_cookies_only_to_the_fit_website", async () => {
		const fit = await Server.start([pdf("%PDF-1.4\nfit"), pdf("%PDF-1.4\nfit")]);
		const moodle = await Server.start([]);
		const url = fit.url("/study/course/IFJ/private/l1.pdf");
		const jar = new CookieJar();
		jar.setCookieSync("fitsess=fixture-fit; Path=/", fit.url("/").href);
		const stage = makeStage();
		for (const withCookies of [true, false]) {
			const s = session(moodle, fit, { fitOrigin: fit.url("/").href });
			if (withCookies) s.setFitCookies(jar);
			const downloaded = await s.download(file(url), stage, limits());
			expect(fs.readFileSync(downloaded.path).subarray(0, 5).toString()).toBe("%PDF-");
		}
		expect(fit.requests[0]).toContain("cookie: fitsess=fixture-fit");
		expect(fit.requests[1]).not.toContain("cookie:");
		expect(moodle.requests.length).toBe(0);
	});

	it("should_reject_unbound_or_foreign_resource_viewer_links", () => {
		const url = new URL("https://moodle.vut.cz/mod/resource/view.php?id=12");
		const viewer =
			"<html><body id='page-mod-resource-view' class='cmid-12'><div id='region-main'><div class='resourceworkaround'><a href='/pluginfile.php/99/assignment.pdf'>Assignment</a></div></div></body></html>";
		expect(() => resourceDownloadUrl(viewer, url)).not.toThrow();
		for (const html of [
			viewer.replaceAll("cmid-12", "cmid-13"),
			viewer.replaceAll("/pluginfile.php/99/assignment.pdf", "https://files.example/a.pdf"),
			viewer.replaceAll("/pluginfile.php/99/assignment.pdf", "/mod/assign/view.php?id=99"),
			viewer.replaceAll("</a>", "</a><a href='/pluginfile.php/100/other.pdf'>Other</a>"),
		]) {
			expect(() => resourceDownloadUrl(html, url)).toThrow();
		}
	});

	it("should_keep_moodle_downloads_working_after_an_external_login_redirect", async () => {
		for (const login of ["/login/", "https://id.vut.cz/auth/"]) {
			const pub = await Server.start([reply(302, `Location: ${login}\r\n`, "", true)]);
			const origin = await Server.start([
				reply(302, `Location: ${pub.url("/private.pdf").href}\r\n`, "", true),
				pdf("%PDF-1.4\nok"),
				reply(403, "", "denied", true),
			]);
			const s = session(origin, pub);
			const stage = makeStage();
			const error = await failure(s.download(file(origin.url("/external.pdf")), stage, limits()));
			expect([error.stage, error.code]).toEqual(["file", "login-page"]);
			const downloaded = await s.download(file(origin.url("/moodle.pdf")), stage, limits());
			expect(downloaded.protectedMoodle).toBe(true);
			expect(pub.requests.length).toBe(1);
			expect(pub.requests[0]).not.toContain("cookie:");
			expect(pub.requests[0]).not.toContain("authorization:");
		}
	});

	it("should_enforce_streamed_size_and_remove_partial_or_timed_out_files", async () => {
		const huge = `%PDF-1.4\n${"x".repeat(80)}`;
		const slow = pdf("%PDF-1.4\n");
		slow.delay = 600;
		for (const [r, limit, code] of [
			[reply(200, "Content-Type: application/pdf\r\n", huge, false), 32n, "size-limit"],
			[slow, 1024n, "body-timeout"],
			[reply(200, "Content-Type: application/pdf\r\n", fixture("login.html"), true), 1024n, "login-or-error-page"],
		] as const) {
			const server = await Server.start([r]);
			// This test is about the idle limit, so it injects a short one against the 600 ms body delay.
			const s = session(server, undefined, { deadlines: { idle: 50 } });
			const stage = makeStage();
			const error = await failure(
				s.download(file(server.url("/a.pdf")), stage, { depth: 1, maxFileBytes: limit }),
			);
			expect(error.code).toBe(code);
			expect(fs.readdirSync(stage.root).length).toBe(0);
		}
	});

	it("should_reject_sixth_redirect_and_accept_bounded_html_page", async () => {
		const replies = [1, 2, 3, 4, 5, 6].map((n) => reply(302, `Location: /r${n}\r\n`, "", true));
		let server = await Server.start(replies);
		let s = session(server);
		const e = await failure(s.page(server.url("/r0")));
		expect(e.code).toBe("redirect-limit");
		expect(server.requests.length).toBe(6);
		server = await Server.start([reply(200, "Content-Type: text/html\r\n", fixture("ial-course.html"), true)]);
		s = session(server);
		const page = await s.page(server.url("/course/view.php?id=302503"));
		expect(page.html).toContain("Grafové algoritmy");
	});

	it("should_accept_supported_binary_svg_and_plaintext_not_false_pdf", () => {
		for (const [name, mime, body] of [
			["a.zip", "application/zip", Buffer.from("PK\x03\x04", "latin1")],
			["a.svg", "image/svg+xml", Buffer.from("<?xml version='1.0'?><svg/>")],
			["Makefile", "", Buffer.from("all:\n\tcc main.c\n")],
			["download", "", Buffer.from("%PDF-1.4")],
		] as const) {
			expect(() => verifyFile(new URL(`https://moodle.vut.cz/${name}`), mime, false, body)).not.toThrow();
		}
		expect(() =>
			verifyFile(new URL("https://moodle.vut.cz/a.pdf"), "application/pdf", true, Buffer.from('{"errorcode":"denied"}')),
		).toThrow();
	});

	it("should_honor_cookie_path_expiry_and_replacement", () => {
		const jar = new CookieJar();
		const root = "https://moodle.vut.cz/";
		jar.setCookieSync("scoped=fixture; Path=/mod/", root);
		jar.setCookieSync("expired=no; Max-Age=0; Path=/", root);
		expect(jar.getCookieStringSync(root)).toBe("");
		expect(jar.getCookieStringSync(new URL("mod/page/view.php", root).href)).toContain("scoped=fixture");
		const s = new MoodleSession(jar);
		s.replaceCookies(new CookieJar());
		expect(s.jar.getCookieStringSync(new URL("mod/page/view.php", root).href)).toBe("");
	});

	it("should_reject_mislabeled_error_fragments_and_xml_html_without_false_protection", async () => {
		for (const body of [
			"<div class='loginform'>please login</div>",
			"<?xml version='1.0'?><html><body><div class='errorbox'>denied</div></body></html>",
		]) {
			const octet = () => reply(200, "Content-Type: application/octet-stream\r\n", body, true);
			const server = await Server.start([octet(), octet()]);
			const s = session(server);
			const stage = makeStage();
			await failure(s.download(file(server.url("/resource")), stage, limits()));
			expect(fs.readdirSync(stage.root).length).toBe(0);
		}
	});

	it("should_not_mark_public_svg_or_plaintext_examples_as_login_denial", async () => {
		for (const [path, mime, body] of [
			["/example.txt", "text/plain", "Example: <div class='loginform'>login</div>"],
			["/example.svg", "image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg'><g class='errorbox'/></svg>"],
		] as const) {
			const server = await Server.start([
				reply(200, `Content-Type: ${mime}\r\n`, body, true),
				reply(200, `Content-Type: ${mime}\r\n`, body, true),
			]);
			const s = session(server);
			const result = await s.download(file(server.url(path)), makeStage(), limits());
			expect(result.protectedMoodle).toBe(false);
		}
	});

	it("should_not_allow_svg_to_override_pdf_zip_or_html_type_evidence", () => {
		for (const [path, mime] of [
			["/a.pdf", "image/svg+xml"],
			["/a.svg", "application/pdf"],
			["/a.svg", "text/html"],
			["/a.zip", "image/svg+xml"],
		]) {
			expect(() => verifyFile(new URL(`https://moodle.vut.cz${path}`), mime as string, false, Buffer.from("<svg/>")), `${path} ${mime}`).toThrow();
		}
	});

	it("should_share_total_deadline_across_redirect_headers_and_protection_control", async () => {
		// Real-time values are injected: total 1000 ms, each delayed reply 600 ms. One delayed reply fits with 400 ms
		// of headroom; two of them cannot, whichever way the hops are timed.
		const deadlines = { total: 1000, headers: 900 };
		const first = reply(302, "Location: /r1\r\n", "", true);
		first.beforeHeaders = 600;
		const second = reply(302, "Location: /r2\r\n", "", true);
		second.beforeHeaders = 600;
		let server = await Server.start([first, second, pdf("%PDF-1.4")]);
		let s = session(server, undefined, { deadlines });
		const error = await failure(s.download(file(server.url("/a.pdf")), makeStage(), limits()));
		expect(["headers-timeout", "total-timeout"]).toContain(error.code);
		expect(server.requests.length).toBeLessThanOrEqual(2);

		const authenticated = pdf("%PDF-1.4");
		authenticated.beforeHeaders = 600;
		const delayed = reply(403, "", "denied", true);
		delayed.beforeHeaders = 600;
		server = await Server.start([authenticated, delayed]);
		s = session(server, undefined, { deadlines });
		const downloaded = await s.download(file(server.url("/a.pdf")), makeStage(), limits());
		expect(downloaded.protectedMoodle).toBe(false);
		expect(downloaded.protectionWarning).not.toBeNull();
	});
});

describe("third-party sign-in", () => {
	it("reports a redirect to a sign-in host as login-required without requesting it", async () => {
		const toGoogle = () => reply(302, "Location: https://accounts.google.com/ServiceLogin?continue=x\r\n", "", true);
		const pub = await Server.start([toGoogle(), toGoogle()]);
		const s = session(await Server.start([]), pub);
		const error = await failure(s.publicPage(pub.url("/file/d/1/view")));
		expect([error.stage, error.code, error.signIn]).toEqual(["page", "login-required", "https://accounts.google.com/ServiceLogin?continue=x"]);
		expect(error.message).toBe("page: login-required");
		const download = await failure(s.download(file(pub.url("/uc")), makeStage(), limits()));
		expect([download.code, download.signIn]).toEqual(["login-page", "https://accounts.google.com/ServiceLogin?continue=x"]);
	});

	it("sends site cookies only to their own host, never to Moodle, and keeps VUT cookies out", async () => {
		const cookie = (domain: string, name: string, extra: Record<string, unknown> = {}) => ({
			domain,
			name,
			value: "v",
			path: "/",
			session: true,
			expires: -1,
			secure: false,
			httpOnly: true,
			...extra,
		});
		const jar = otherSiteCookieJar(
			[
				cookie("127.0.0.1", "SID"),
				cookie("other.example", "ELSEWHERE"),
				cookie(".vut.cz", "VUTSSO"),
				cookie("127.0.0.1", "OLD", { session: false, expires: 1 }),
			],
			Date.now() / 1000,
		);
		expect(jar.getCookieStringSync("https://www.vut.cz/")).toBe("");
		const pub = await Server.start([reply(200, "Content-Type: text/html\r\n", "<html>ok</html>", true)]);
		const moodle = await Server.start([reply(200, "Content-Type: text/html\r\n", "<html>moodle</html>", true)]);
		const s = session(moodle, pub);
		s.setSiteCookies(jar);
		await s.publicPage(pub.url("/"));
		await s.page(moodle.url("/my/"));
		expect(pub.requests[0]).toMatch(/\r\ncookie: sid=v\r\n/);
		expect(pub.requests[0]).not.toMatch(/elsewhere|old=/);
		expect(moodle.requests[0]).not.toContain("sid=");
	});
});

describe("publicPage charset", () => {
	// "Signály a předmětu" in ISO-8859-2: ř = 0xF8 and ě = 0xEC (windows-1252 would read them as ø and ì).
	const latin2 = Buffer.from([
		...Buffer.from("Sign"), 0xe1, ...Buffer.from("ly a p"), 0xf8, ...Buffer.from("edm"), 0xec, ...Buffer.from("tu"),
	]);
	const page = (head: string) => Buffer.concat([Buffer.from(`<HTML><HEAD>${head}</HEAD><BODY><H1>`), latin2, Buffer.from("</H1></BODY></HTML>")]);
	const fetchPublic = async (headers: string, body: Buffer) => {
		const pub = await Server.start([reply(200, headers, body, true)]);
		return session(await Server.start([]), pub).publicPage(pub.url("/study/course/ISS/public/"));
	};

	it("decodes in the charset of a multi-line http-equiv meta when the header names none (the ISS page)", async () => {
		const meta = '<META HTTP-EQUIV="Content-Type" CONTENT="text/html;\ncharset=iso-8859-2">';
		const got = await fetchPublic("Content-Type: text/html\r\n", page(meta));
		expect(got.html).toContain("<H1>Signály a předmětu</H1>");
	});

	it("decodes in the Content-Type charset, which wins over a meta tag", async () => {
		const got = await fetchPublic("Content-Type: text/html; charset=ISO-8859-2\r\n", page('<meta charset="utf-8">'));
		expect(got.html).toContain("Signály a předmětu");
	});

	it("keeps strict UTF-8 when nothing declares a known charset", async () => {
		const utf8 = Buffer.from("<html><h1>Signály a předmětu</h1></html>");
		expect((await fetchPublic("Content-Type: text/html\r\n", utf8)).html).toContain("Signály a předmětu");
		const error = await failure(fetchPublic("Content-Type: text/html; charset=no-such-charset\r\n", page("")));
		expect([error.stage, error.code]).toEqual(["page", "invalid-utf8"]);
	});
});
