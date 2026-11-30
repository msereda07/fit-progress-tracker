// Ports of the in-source tests of src/import/live.rs (8) and of tests/moodle_live.rs (1).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CookieJar } from "tough-cookie";
import { afterEach, describe, expect, it } from "vitest";
import { attachFit, collectWith, pageLinks } from "../src/import/live";
import { readCourseHtml } from "../src/import/moodle";
import { LiveError, newLimits } from "../src/net/errors";
import { type CourseTarget, MoodleSession } from "../src/net/http";
import { OwnedStage, sweepDeadSessions } from "../src/net/stage";
import { RecordingSink } from "./live-helpers";
import { fixture, reply, runCleanups, Server, session, stage } from "./net-helpers";

afterEach(runCleanups);

const HTML = "Content-Type: text/html\r\n";
const PDF = "Content-Type: application/pdf\r\n";
const course = (origin: string): string => fixture("ial-course.html").replaceAll("https://moodle.vut.cz", origin);
const target = (server: Server): CourseTarget => ({ url: server.url("/course/view.php?id=302503"), courseId: "302503" });
const none = async () => null;

/** Two files: the first is rejected as invalid, the second downloads. */
function twoFileServer(): Promise<Server> {
	const html = fixture("ial-course.html").replaceAll(
		"https://moodle.vut.cz/pluginfile.php/1372005/mod_folder/intro/03_2026_Zasobnik_fronta.pdf",
		"https://external.example/not-a-page.html",
	);
	return Server.start((origin) => [
		reply(200, HTML, html.replaceAll("https://moodle.vut.cz", origin), true),
		reply(200, PDF, "invalid", true),
		reply(200, PDF, "%PDF-1.4", true),
		reply(403, "", "denied", true),
	]);
}

describe("live", () => {
	it("should_collect_depth_zero_files_and_keep_failure_then_continue", async () => {
		const server = await twoFileServer();
		const collected = await collectWith(session(server), target(server), null, newLimits(0, 1n), stage(), new RecordingSink(), none);
		expect(collected.materials.length).toBe(2);
		expect(collected.protected_files).toBe(1);
		expect(collected.materials[0]?.staged).toBeInstanceOf(LiveError);
		expect(collected.materials[1]?.staged).not.toBeInstanceOf(LiveError);
		expect(collected.access_expired).toBe(false);
		expect(collected.truncated).toBe(false);
		expect(collected.course.diagnostics.some((d) => d.code === "depth-limit")).toBe(true);
	});

	it("should_fetch_known_activity_details_at_depth_one_and_keep_file_denials_visible", async () => {
		const server = await Server.start((origin) => [
			reply(200, HTML, course(origin), true),
			reply(200, HTML, fixture("ial-presentations.html").replaceAll("https://moodle.vut.cz", origin), true),
			reply(
				200,
				HTML,
				"<html><body class='course-302503 cmid-712822' id='page-mod-folder-view'><div id='region-main'><div id='intro' class='activity-description'>Self study.</div></div></body></html>",
				true,
			),
			reply(200, HTML, fixture("ial-assignment.html").replaceAll("https://moodle.vut.cz", origin), true),
			...Array.from({ length: 6 }, () => reply(403, "", "denied", true)),
		]);
		const c = await collectWith(session(server), target(server), null, newLimits(1, 1n), stage(), new RecordingSink(), none);
		expect(c.materials.length).toBe(6);
		expect(c.protected_files).toBe(0);
		expect(c.course.sections[1]?.activities[0]?.detail_html).not.toBeNull();
		expect(c.materials.every((m) => m.staged instanceof LiveError)).toBe(true);
		expect(c.access_expired).toBe(false);
	});

	it("leaves linked pages outside the fetch whitelist online without requesting them", async () => {
		const denials = () => Array.from({ length: 10 }, () => reply(403, "", "denied", true));
		const off = await Server.start((origin) => [reply(200, HTML, course(origin), true), ...denials()]);
		const hosts = await collectWith(session(off), target(off), null, { ...newLimits(1, 1n), hosts: ["moodle.vut.cz"] }, stage(), new RecordingSink(), none);
		const page = (id: string) => new URL(id).pathname + new URL(id).search;
		const skipped = hosts.course.diagnostics.filter((d) => d.code === "not-whitelisted").map((d) => page(d.source_id));
		expect(skipped.length).toBe(3);
		expect(hosts.course.diagnostics.some((d) => d.code === "page-failed")).toBe(false);
		expect(hosts.course.sections[1]?.activities[0]?.detail_html).toBeNull();

		const none_ = await Server.start((origin) => [reply(200, HTML, course(origin), true), ...denials()]);
		const types = await collectWith(session(none_), target(none_), null, { ...newLimits(1, 1n), activities: [] }, stage(), new RecordingSink(), none);
		const left = types.course.diagnostics.filter((d) => d.code === "not-whitelisted").map((d) => page(d.source_id));
		expect(left).toEqual(skipped);
		expect(left.every((id) => id.startsWith("/mod/"))).toBe(true);
		expect(types.materials.length).toBe(hosts.materials.length);
	});

	it("should_stop_authenticated_requests_after_sso_expiry_and_return_validated_partial_course", async () => {
		const server = await Server.start((origin) => [
			reply(200, HTML, course(origin), true),
			reply(303, "Location: https://id.vut.cz/auth/common/oauth2/authorize\r\n", "", true),
		]);
		const s = stage();
		const c = await collectWith(session(server), target(server), null, newLimits(1, 1n), s, new RecordingSink(), none);
		expect(c.access_expired).toBe(true);
		expect(c.materials.length).toBe(3);
		expect(c.materials.every((m) => m.staged instanceof LiveError)).toBe(true);
		expect(fs.readdirSync(s.root).length).toBe(0);
	});

	it("should_stop_after_http_200_login_disguised_as_file", async () => {
		const server = await Server.start((origin) => [
			reply(200, HTML, course(origin), true),
			reply(200, HTML, fixture("login.html"), true),
		]);
		const c = await collectWith(session(server), target(server), null, newLimits(0, 1n), stage(), new RecordingSink(), none);
		expect(c.access_expired).toBe(true);
		expect(c.materials.every((m) => m.staged instanceof LiveError)).toBe(true);
	});

	it("should_emit_phase_count_and_file_events_in_order", async () => {
		const server = await twoFileServer();
		const s = stage();
		const sink = new RecordingSink();
		await collectWith(session(server), target(server), null, newLimits(0, 1n), s, sink, none);
		const kinds = sink.events.map((e) => (e.event === "phase" ? `phase:${e.phase}` : `${e.event}:${e.phase}`));
		expect(kinds).toEqual([
			"phase:course",
			"phase:pages",
			"count:pages",
			"phase:files",
			"count:files",
			"file:files",
			"count:files",
			"file:files",
			"count:files",
		]);
		const files = sink.events.filter((e) => e.event === "file");
		expect(files[0].outcome).toBe("failed");
		expect(files[0].code).toBe("invalid-pdf");
		expect(typeof files[0].message).toBe("string");
		expect(files[1].outcome).toBe("downloaded");
		expect("code" in files[1]).toBe(false);
		expect([files[1].done, files[1].total]).toEqual([2, 2]);
		expect(sink.events.every((e) => e.v === 1)).toBe(true);
		s.cleanup();
	});

	it("should_return_cancelled_and_remove_stage_when_stopped_between_files", async () => {
		const server = await twoFileServer();
		const s = stage();
		const sink = new RecordingSink(1);
		const error = await collectWith(session(server), target(server), null, newLimits(0, 1n), s, sink, none).then(
			() => null,
			(e: unknown) => e,
		);
		expect(error).toBeInstanceOf(LiveError);
		const live = error as LiveError;
		expect([live.stage, live.code]).toEqual(["import", "cancelled"]);
		expect(live.toString()).toBe("import: cancelled");
		expect(sink.events.filter((e) => e.event === "file").length).toBe(1);
		const root = s.root;
		s.cleanup();
		expect(fs.existsSync(root)).toBe(false);
	});

	it("should_warn_and_continue_when_fit_sign_in_fails_but_stop_on_cancellation", async () => {
		const s = new MoodleSession(new CookieJar());
		let sink = new RecordingSink();
		await attachFit(s, sink, async () => {
			throw new LiveError("browser", "fit-login-timeout");
		});
		expect(sink.warnings.length).toBe(1);
		expect(sink.warnings[0]?.[0]).toBe("fit-login-skipped");
		expect(sink.warnings[0]?.[1]).toContain("fit-login-timeout");
		sink = new RecordingSink();
		await attachFit(s, sink, async () => new CookieJar());
		expect(sink.warnings).toEqual([]);
		const error = await attachFit(s, sink, async () => {
			throw LiveError.cancelled();
		}).then(
			() => null,
			(e: unknown) => e,
		);
		expect((error as LiveError).code).toBe("cancelled");
		expect(sink.warnings).toEqual([]);
	});

	it("should_sweep_only_dead_pid_session_dirs_and_keep_live_ones", () => {
		const parent = stage(os.tmpdir());
		const own = OwnedStage.create(parent.root);
		const mine = process.pid;
		const dead = path.join(parent.root, "fpt-session-4000000000-1-1");
		const live = path.join(parent.root, `fpt-session-${mine}-1-1`);
		const chrome = path.join(parent.root, "fpt-session-4000000000-2-2");
		const other = path.join(parent.root, "not-fpt-session-4000000000-3");
		for (const dir of [dead, live, chrome, other]) fs.mkdirSync(dir);
		fs.writeFileSync(path.join(dead, "download-0.part"), "x");
		fs.symlinkSync(`host-${mine}`, path.join(chrome, "SingletonLock"));
		expect(sweepDeadSessions(parent.root, own.root)).toBe(1);
		expect(fs.existsSync(dead)).toBe(false);
		expect(fs.existsSync(live) && fs.existsSync(other) && fs.existsSync(own.root)).toBe(true);
		expect(fs.existsSync(chrome)).toBe(true);
	});

	it("stages under a temp dir reached through a symlink (macOS /var -> /private/var)", () => {
		const parent = stage(os.tmpdir());
		const link = path.join(parent.root, "var");
		fs.symlinkSync(parent.root, link);
		const inner = OwnedStage.create(link);
		expect(path.dirname(inner.root)).toBe(fs.realpathSync(parent.root));
		inner.cleanup();
	});
});

describe("moodle_live", () => {
	it("should_only_follow_known_useful_selected_course_pages", () => {
		const html = fixture("ial-course.html");
		const c = readCourseHtml(html, "https://moodle.vut.cz/course/view.php?id=302503", null);
		const augmented = `${html}<a href='https://moodle.vut.cz/mod/folder/view.php?id=999'>unknown</a><a href='https://moodle.vut.cz/course/view.php?id=999'>other course</a><a href='https://external.example/a.html'>external</a>`;
		const links = pageLinks(c, augmented, c.source.url);
		expect(links.length).toBe(3);
		expect(links.some((l) => l.endsWith("id=712821"))).toBe(true);
		expect(links.some((l) => l.includes("id=999") || l.includes("forum"))).toBe(false);
	});
});
