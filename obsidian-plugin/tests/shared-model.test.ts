import { describe, expect, it } from "vitest";
import { BackendError } from "../src/backend";
import type { NextcloudSyncResult } from "../src/contract";
import {
	deletedIn, describeSharedError, formatBytes, joinResults, parseSharedSettings, sharedRow, shareSubjects, syncSummary, withRemote,
} from "../src/shared-model";

const empty: NextcloudSyncResult = {
	manifest: "/w/ISS/Nextcloud/ISS.toml", folder: "/w/ISS/Nextcloud",
	added: [], updated: [], copied: [], removed_on_server: [], skipped: [], failed: [],
};
const found = { code: "ISS", folders: ["iss"], size: 1, synced: true, changed: false };

describe("shared materials model", () => {
	it("cleans saved settings and defaults to off", () => {
		expect(parseSharedSettings(undefined)).toEqual({ enabled: false, secret: "", separate: false, subjects: {} });
		expect(
			parseSharedSettings({
				enabled: true,
				secret: "fit-share",
				separate: true,
				subjects: { "2026-2027/winter/ISS": { enabled: true, chosen: true, skip: ["a", 3], recordings: "yes" }, bad: 1 },
			}),
		).toEqual({
			enabled: true,
			secret: "fit-share",
			separate: true,
			subjects: { "2026-2027/winter/ISS": { enabled: true, chosen: true, skip: ["a"], recordings: false } },
		});
	});

	it("shows a row for every state of a subject", () => {
		expect(sharedRow(null, false, false)).toBeNull();
		expect(sharedRow(null, true, true)).toMatchObject({ toggle: true, sync: true });
		expect(sharedRow({ ...found, folders: [] }, false, false)).toEqual({ toggle: false, sync: false, status: "No shared folder" });
		expect(sharedRow({ ...found, folders: ["iss", "ISS"] }, true, false)).toEqual({
			toggle: false, sync: false, status: "Several folders match: iss, ISS",
		});
		expect(sharedRow(found, false, true)).toEqual({ toggle: true, sync: false, status: "" });
		expect(sharedRow({ ...found, synced: false, changed: true }, true, false)?.status).toBe("Not downloaded yet");
		expect(sharedRow({ ...found, changed: true }, true, true)?.status).toBe("Changes available");
		expect(sharedRow(found, true, true)?.status).toBe("Up to date");
	});

	it("explains errors and says what helps", () => {
		const failed = (message: string) => new BackendError("failed", message, "nextcloud-sync");
		expect(describeSharedError(failed("nextcloud: link-refused"), true)).toEqual({ message: "The shared link does not work.", action: "settings" });
		expect(describeSharedError(failed("nextcloud: connect-failed"), true).message).toContain("Finished files are kept");
		expect(describeSharedError(failed("nextcloud: connect-failed"), false).message).not.toContain("Finished files");
		expect(describeSharedError(failed("nextcloud: ambiguous-folder: iss, ISS"), true).message).toContain("iss, ISS");
		expect(describeSharedError(new BackendError("cancelled", "import: cancelled", "nextcloud-sync"), true)).toMatchObject({ action: null });
		expect(describeSharedError(failed("not enough disk space: 8.1 GB to download, 2.0 GB free"), true).message).toContain("8.1 GB");
	});

	it("summarises a sync and lists only what needs a look", () => {
		expect(syncSummary("ISS", empty)).toEqual({ text: "ISS shared materials: nothing new", details: [] });
		expect(syncSummary("ISS", { ...empty, added: ["a", "b"], updated: ["c"] })).toEqual({
			text: "ISS shared materials: 2 new, 1 updated", details: [],
		});
		const { text, details } = syncSummary("ISS", {
			...empty,
			copied: [{ path: "n/a.md", copy: "n/a (server 2026-12-24).md" }],
			failed: [{ path: "b.pdf", reason: "size-mismatch" }],
			removed_on_server: ["c.pdf"],
		});
		expect(text).toBe("ISS shared materials: 1 saved as a copy, 1 failed");
		expect(details.map((d) => d.rows)).toEqual([
			[{ name: "b.pdf", note: "changed during the download" }],
			[{ name: "n/a.md", note: "a (server 2026-12-24).md" }],
			[{ name: "c.pdf", note: "" }],
		]);
	});

	it("lists a deleted file in its folder, and a loose one also at the subject", () => {
		const nested = { id: "1", path: "exams/2019/a.pdf", section: "exams", size: 1 };
		const loose = { id: "2", path: "readme.md", section: "general", size: null };
		expect(deletedIn([nested, loose], "exams")).toEqual([nested]);
		expect(deletedIn([nested, loose], "general")).toEqual([loose]);
		expect(deletedIn([nested, loose], null)).toEqual([loose]);
	});

	it("adds files that are only on the server to a list, but not deleted ones", () => {
		const files = ["exams/old/a.pdf", "exams/gone.pdf", "New folder/b.zip", "c.md"].map((path) => ({ path, size: 1 }));
		const before = withRemote(null, "ISS", "/w/Nextcloud/ISS", []);
		const local = {
			...before,
			sections: [{ id: "exams", title: "exams", path: null, source_url: null }],
			shared: { deleted: [{ id: "1", path: "exams/gone.pdf", section: "exams", size: 1 }] },
		};
		const { sections, links } = withRemote(local, "ISS", "/w/Nextcloud/ISS", files);
		expect(sections.map(({ title }) => title)).toEqual(["exams", "New folder"]);
		expect(links!.map(({ title, parent, type, reason }) => [title, parent, type, reason])).toEqual([
			["a.pdf", "exams", "doc", "remote"],
			["b.zip", sections[1]!.id, "code", "remote"],
			["c.md", null, expect.any(String), "remote"],
		]);
		expect(local.sections).toHaveLength(1);
	});

	it("knows which folders of the share are subjects", () => {
		const folders = ["iss", "Recordings", ".trash", "IAL", "ial", "izp"].map((name, i) => ({ name, size: i }));
		expect(shareSubjects(folders).map(({ code, name }) => [code, name])).toEqual(expect.arrayContaining([["IAL", "IAL"], ["ISS", "iss"], ["IZP", "izp"]]));
		expect(shareSubjects(folders).map(({ code }) => code)).not.toContain("TRASH");
	});

	it("joins the results of a download in two parts", () => {
		const first = { ...empty, added: ["a"], skipped: [{ path: "b", reason: "x" }, { path: "c", reason: "unsafe-name" }], failed: [{ path: "d", reason: "x" }] };
		const again = { ...empty, added: ["b"], failed: [{ path: "d", reason: "size-mismatch" }] };
		expect(joinResults(first, again, ["b", "d"])).toMatchObject({
			added: ["a", "b"], skipped: [{ path: "c", reason: "unsafe-name" }], failed: [{ path: "d", reason: "size-mismatch" }],
		});
	});

	it("formats sizes", () => {
		expect([0, 999, 1200, 225_400_000, 1_600_000_000, 999_600_000].map(formatBytes)).toEqual(["0 B", "999 B", "1.2 kB", "225 MB", "1.6 GB", "1 GB"]);
	});
});
