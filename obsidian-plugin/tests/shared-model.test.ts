import { describe, expect, it } from "vitest";
import { BackendError } from "../src/backend";
import type { NextcloudSyncResult } from "../src/contract";
import { deletedIn, describeSharedError, formatBytes, parseSharedSettings, sharedRow, syncSummary } from "../src/shared-model";

const empty: NextcloudSyncResult = {
	manifest: "/w/ISS/Nextcloud/ISS.toml", folder: "/w/ISS/Nextcloud",
	added: [], updated: [], copied: [], removed_on_server: [], skipped: [], failed: [],
};
const found = { code: "ISS", folders: ["iss"], synced: true, changed: false };

describe("shared materials model", () => {
	it("cleans saved settings and defaults to off", () => {
		expect(parseSharedSettings(undefined)).toEqual({ enabled: false, secret: "", subjects: {} });
		expect(
			parseSharedSettings({
				enabled: true,
				secret: "fit-share",
				subjects: { "2026-2027/winter/ISS": { enabled: true, chosen: true, skip: ["a", 3], recordings: "yes" }, bad: 1 },
			}),
		).toEqual({
			enabled: true,
			secret: "fit-share",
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
		expect(describeSharedError(failed("nextcloud: link-refused"), true)).toEqual({ message: "The shared link no longer works.", action: "settings" });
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

	it("formats sizes", () => {
		expect([0, 999, 1200, 225_400_000, 1_600_000_000, 999_600_000].map(formatBytes)).toEqual(["0 B", "999 B", "1.2 kB", "225 MB", "1.6 GB", "1 GB"]);
	});
});
