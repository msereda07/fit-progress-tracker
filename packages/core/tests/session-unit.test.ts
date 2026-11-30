// Ports of the in-source tests of src/import/session.rs not covered by net-session-payload.test.ts (Phase 5a
// ported its four `read_payload` cases): course listing, the session check, and the check-moodle comparison.
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { crawlPages, finishCollection, type LiveCollection, type PageCrawl } from "../src/import/live";
import type { Course, FileReference } from "../src/import/model";
import { endpointId } from "../src/import/moodle";
import { checkSessionWith, compare, coursesWith, localManifest } from "../src/import/session";
import { LiveError, newLimits } from "../src/net/errors";
import type { CourseTarget } from "../src/net/http";
import { get } from "../src/storage/import";
import { RecordingSink } from "./live-helpers";
import { fixture, reply, runCleanups, Server, session, stage } from "./net-helpers";

afterEach(runCleanups);

const HTML = "Content-Type: text/html\r\n";
const target = (server: Server): CourseTarget => ({ url: server.url("/course/view.php?id=302503"), courseId: "302503" });
const none = async () => null;

function failedCollection(course: Course, references: readonly FileReference[]): LiveCollection {
	return {
		course: structuredClone(course),
		materials: references.map((r) => ({ reference: structuredClone(r), staged: new LiveError("session", "denied") })),
		protected_files: 0,
		truncated: false,
		access_expired: false,
	};
}

describe("session", () => {
	it("should_list_enrolled_courses_from_frontpage_fixture", async () => {
		const server = await Server.start((origin) => [reply(200, HTML, fixture("frontpage.html").replaceAll("https://moodle.vut.cz", origin), true)]);
		const terms = await coursesWith(session(server), server.url("/local/customfrontpage/index.php"));
		expect(terms.length).not.toBe(0);
		expect(terms.flatMap((t) => t.courses).every((c) => endpointId(c.url, "/course/view.php") !== undefined)).toBe(true);
	});

	it("should_prove_dashboard_and_course_then_classify_sso_redirect_as_expired", async () => {
		const server = await Server.start((origin) => [
			reply(200, HTML, "<html><body id='page-my-index'>ok</body></html>", true),
			reply(200, HTML, fixture("ial-course.html").replaceAll("https://moodle.vut.cz", origin), true),
			reply(303, "Location: https://id.vut.cz/auth/common/oauth2/authorize\r\n", "", true),
		]);
		const s = session(server);
		const limits = newLimits(0, 1n);
		const result = await checkSessionWith(s, server.url("/my/"), target(server), null, limits);
		expect(result.checked).toEqual(["dashboard", "course"]);
		expect(result.protected_file).toBeNull();
		const expired = await checkSessionWith(s, server.url("/my/"), null, null, limits).then(
			() => null,
			(e: unknown) => (e as Error).message,
		);
		expect(expired).toBe("session: expired");
	});

	it("should_compare_crawl_with_local_manifest_without_downloading_files", async () => {
		const server = await Server.start((origin) => {
			const html = fixture("ial-course.html").replaceAll("https://moodle.vut.cz", origin);
			return [reply(200, HTML, html, true), reply(200, HTML, html, true)];
		});
		const t = target(server);
		const limits = newLimits(0, 1n);
		const crawl = (sink: RecordingSink): Promise<PageCrawl> => crawlPages(session(server), t, null, limits, sink, none);
		const sink = new RecordingSink();
		const first = await crawl(sink);
		expect(sink.events.some((e) => e.phase === "files")).toBe(false);
		expect(first.references.length).not.toBe(0);
		const fresh = compare(t, first, null).result as any;
		expect(fresh.status).toBe("not_local");
		expect(fresh.new.sections.length).not.toBe(0);

		// Publish with every file failed: artifacts are recorded, nothing downloaded.
		const dir = stage();
		const destination = path.join(dir.root, "IAL");
		const partial = await finishCollection(failedCollection(first.course, first.references), destination, new RecordingSink()).then(
			() => "",
			(e: unknown) => (e as Error).message,
		);
		expect(partial).toContain("partial live import retained");
		const local = localManifest(destination, t);
		if (local === null) throw new Error("no local manifest");
		const before = fs.readFileSync(local.path);

		const second = await crawl(new RecordingSink());
		const same = compare(t, second, { path: local.path, doc: local.doc.clone() }).result as any;
		expect(same.status, JSON.stringify(same)).toBe("unchanged");
		expect(same.removed).toEqual({ sections: [], items: [], files: [] });

		// Local drift: a renamed section upstream, a missing item, a stale artifact.
		const doc = local.doc;
		const section = (doc.root.aot("sections") ?? []).find((s) => s.has("source_id"));
		if (section === undefined) throw new Error("no section");
		doc.setValue(section, "source_title", "Old title");
		const items = doc.root.aot("items") ?? [];
		const removedItem = items.find((i) => {
			const s = get(i, "source_id");
			return s !== undefined && s.includes(":cm:") && !s.includes(":file:");
		});
		if (removedItem === undefined) throw new Error("no activity item");
		const gone = get(removedItem, "source_id");
		doc.removeTable(doc.root, "items", removedItem);
		doc.pushTable(doc.root, "artifacts", [
			["id", "stale"],
			["owner_source_id", first.course.source.id],
			["source_url", server.url("/pluginfile.php/1/gone.pdf").href],
		]);
		const drift = compare(t, second, { path: local.path, doc }).result as any;
		expect(drift.status).toBe("changed");
		expect(drift.retitled[0].old).toBe("Old title");
		expect(drift.new.items[0].source_id).toBe(gone);
		expect(drift.removed.files[0].id).toBe("stale");
		expect(fs.readFileSync(local.path)).toEqual(before);
	});

	// Removed-only drift must not set `changed`: an import keeps local entries whose source vanished, so a flag
	// would stay set after every re-import.
	it("should_keep_removed_only_drift_out_of_changed_because_import_keeps_local_entries", async () => {
		const server = await Server.start((origin) => [reply(200, HTML, fixture("ial-course.html").replaceAll("https://moodle.vut.cz", origin), true)]);
		const t = target(server);
		const full = await crawlPages(session(server), t, null, newLimits(0, 1n), new RecordingSink(), none);
		const dir = stage();
		const destination = path.join(dir.root, "IAL");
		await finishCollection(failedCollection(full.course, full.references), destination, new RecordingSink()).catch(() => {});

		// Upstream drops one Page/Assignment activity (and the files it owns).
		const course = structuredClone(full.course);
		let gone = "";
		for (const section of course.sections) {
			const index = section.activities.findIndex((a) => a.kind === "page" || a.kind === "assignment");
			if (index >= 0) {
				gone = (section.activities.splice(index, 1)[0] as { source: { id: string } }).source.id;
				break;
			}
		}
		expect(gone).not.toBe("");
		const reduced: PageCrawl = {
			course,
			references: full.references.filter((r) => r.owner_id !== gone),
			pages: 1,
			truncated: false,
			access_expired: false,
		};
		const removedOnly = (label: string): void => {
			const local = localManifest(destination, t);
			if (local === null) throw new Error("no local manifest");
			const result = compare(t, reduced, local).result as any;
			const removed = result.removed.items.map((i: any) => i.source_id);
			expect(removed, `${label}: ${JSON.stringify(result)}`).toEqual([gone]);
			expect(result.changed, label).toBe(false);
			expect(result.status, label).toBe("unchanged");
		};
		removedOnly("before re-import");
		// Re-importing the reduced course does not drop the local entry ...
		await finishCollection(failedCollection(reduced.course, reduced.references), destination, new RecordingSink()).catch(() => {});
		// ... so a removed-only `changed` would never clear.
		removedOnly("after re-import");
	});
});
