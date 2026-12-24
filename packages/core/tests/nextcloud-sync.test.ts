// The sync rules of docs "Nextcloud shared materials", against a local stand-in for the share.
import * as fs from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { NextcloudSyncResult } from "../src/contract";
import { Engine } from "../src/engine";
import { checkShare, checkSubject, listShared, type SharedLimits, type SharedRequest, syncShared } from "../src/import/nextcloud";
import type { ImportSink } from "../src/import/saved";
import { readState } from "../src/storage/shared";
import { makeRoot, put, read, SEM, snapshot } from "./helpers";
import { runCleanups } from "./net-helpers";
import { FakeNextcloud, TOKEN } from "./nextcloud-server";

afterEach(runCleanups);

const DIR = `${SEM}/ISS-Signals`;
const SHARED = `${DIR}/Nextcloud`;
const ADDRESS = "ISS/Nextcloud";
const PLENTY = (): number => 1e12;

const FILES = {
	"iss/1_lectures/01.pdf": "%PDF one",
	"iss/1_lectures/02.pdf": "%PDF two",
	"iss/5_notes/deep/er/notes.md": "- [ ] read\n",
	"iss/readme.txt": "root file",
	"iss/1_lectures/.hidden": "no",
	"iss/5_notes/__pycache__/x.pyc": "no",
	"0_zaznamy/ISS/lecture1.mp4": "video",
	"ial/other.pdf": "not mine",
};

interface Setup {
	root: string;
	engine: Engine;
	server: FakeNextcloud;
	events: unknown[];
	sync(request?: Partial<SharedRequest>, limits?: Partial<SharedLimits>, sink?: Partial<ImportSink>, signal?: AbortSignal): Promise<NextcloudSyncResult>;
	paths(): Promise<string[]>;
	deleted(): Promise<string[]>;
	remove(path: string): Promise<void>;
}

async function setup(files: Record<string, string> = FILES): Promise<Setup> {
	const root = makeRoot();
	const engine = new Engine({ root });
	await engine.createSubject(SEM, "ISS", "Signals");
	const server = await FakeNextcloud.start(files);
	const events: unknown[] = [];
	const items = async () => (await engine.listItems(SEM, ADDRESS)).items;
	return {
		root,
		engine,
		server,
		events,
		sync: (request = {}, limits = {}, sink = {}, signal) =>
			syncShared(
				server.share(signal), root, SEM, "ISS",
				{ skip: [], recordings: false, ...request },
				{ maxFileBytes: 1_000_000n, ...limits },
				{ event: (e) => events.push(e), cancelled: () => signal?.aborted === true, ...sink },
				PLENTY,
			),
		paths: async () => (await items()).map((i) => i.path as string).sort(),
		deleted: async () => ((await engine.listItems(SEM, ADDRESS)).shared?.deleted ?? []).map((d) => d.path).sort(),
		remove: async (path) => void (await engine.deleteNode(SEM, ADDRESS, (await items()).find((i) => i.path === path)?.id as string)),
	};
}

const summary = ({ added, updated, copied, removed_on_server, skipped, failed }: NextcloudSyncResult) => ({
	added: [...added].sort(), updated, copied, removed_on_server, skipped, failed,
});
const NOTHING = { added: [], updated: [], copied: [], removed_on_server: [], skipped: [], failed: [] };

describe("syncShared", () => {
	it("should_download_everything_new_and_then_nothing", async () => {
		const s = await setup();
		const first = await s.sync();
		expect(summary(first)).toEqual({ ...NOTHING, added: ["1_lectures/01.pdf", "1_lectures/02.pdf", "5_notes/deep/er/notes.md", "readme.txt"] });
		expect(await s.paths()).toEqual(first.added.sort());
		expect(read(s.root, `${SHARED}/5_notes/deep/er/notes.md`)).toBe("- [ ] read\n");
		expect((await s.engine.listSections(SEM, ADDRESS)).sections.map((x) => x.title)).toEqual(["1_lectures", "5_notes", "General"]);
		expect(fs.existsSync(join(s.root, SHARED, ".fit-partial"))).toBe(false);
		s.server.take();
		expect(summary(await s.sync())).toEqual(NOTHING);
		// The share, then the unchanged subject folder; nothing below it.
		expect(s.server.take()).toEqual(["PROPFIND ", "PROPFIND iss"]);
	});

	it("should_replace_unedited_files_keep_ratings_and_list_only_changed_folders", async () => {
		const s = await setup();
		await s.sync();
		const id = (await s.engine.listItems(SEM, ADDRESS)).items.find((i) => i.path === "1_lectures/01.pdf")?.id as string;
		await s.engine.rate({ semester: SEM, subject: ADDRESS, item: id }, 7);
		s.server.files.set("iss/1_lectures/01.pdf", "%PDF one, corrected");
		s.server.take();
		expect(summary(await s.sync())).toEqual({ ...NOTHING, updated: ["1_lectures/01.pdf"] });
		expect(s.server.take()).toEqual(["PROPFIND ", "PROPFIND iss", "PROPFIND iss/1_lectures", "GET iss/1_lectures/01.pdf"]);
		expect(read(s.root, `${SHARED}/1_lectures/01.pdf`)).toBe("%PDF one, corrected");
		expect((await s.engine.listItems(SEM, ADDRESS)).items.find((i) => i.id === id)?.rating).toBe(7);
	});

	it("should_keep_an_edited_file_and_save_the_server_version_as_a_copy", async () => {
		const s = await setup();
		await s.sync();
		const note = "5_notes/deep/er/notes.md";
		put(s.root, `${SHARED}/${note}`, "- [x] read\n");
		expect(summary(await s.sync())).toEqual(NOTHING);
		s.server.files.set(`iss/${note}`, "- [ ] read all\n");
		const copy = "5_notes/deep/er/notes (server 2026-05-05).md";
		expect(summary(await s.sync())).toEqual({ ...NOTHING, copied: [{ path: note, copy }] });
		expect(read(s.root, `${SHARED}/${note}`)).toBe("- [x] read\n");
		expect(read(s.root, `${SHARED}/${copy}`)).toBe("- [ ] read all\n");
		expect(await s.paths()).toContain(copy);
		// The next version on the same day gets its own copy; an unchanged server adds none.
		expect(summary(await s.sync())).toEqual(NOTHING);
		s.server.files.set(`iss/${note}`, "- [ ] read everything\n");
		expect((await s.sync()).copied).toEqual([{ path: note, copy: "5_notes/deep/er/notes (server 2026-05-05 2).md" }]);
	});

	it("should_keep_an_edit_made_while_the_new_version_downloads", async () => {
		const s = await setup();
		await s.sync();
		s.server.files.set("iss/readme.txt", "newer root file");
		s.server.handler = (request, _response, path) => {
			if (request.method === "GET" && path === "iss/readme.txt") put(s.root, `${SHARED}/readme.txt`, "my edit");
			return false;
		};
		expect((await s.sync()).copied).toEqual([{ path: "readme.txt", copy: "readme (server 2026-05-05).txt" }]);
		expect(read(s.root, `${SHARED}/readme.txt`)).toBe("my edit");
	});

	it("should_keep_files_that_were_there_before_the_state_and_never_replace_one_of_unknown_origin", async () => {
		const s = await setup();
		await s.sync();
		put(s.root, `${SHARED}/5_notes/deep/er/notes.md`, "- [x] read\n");
		put(s.root, `${SHARED}/readme.txt`, "longer than the server version");
		put(s.root, `${SHARED}/.fit-nextcloud.json`, '{"v":1,"files":');
		s.server.take();
		expect(summary(await s.sync())).toEqual({ ...NOTHING, copied: [{ path: "readme.txt", copy: "readme (server 2026-05-05).txt" }] });
		expect(s.server.take().filter((r) => r.startsWith("GET"))).toEqual(["GET iss/readme.txt"]);
		s.server.files.set("iss/5_notes/deep/er/notes.md", "changed on the server");
		expect((await s.sync()).copied).toHaveLength(1);
		expect(read(s.root, `${SHARED}/5_notes/deep/er/notes.md`)).toBe("- [x] read\n");
	});

	it("should_keep_and_name_once_a_file_removed_on_the_server", async () => {
		const s = await setup();
		await s.sync();
		s.server.files.delete("iss/1_lectures/02.pdf");
		expect(summary(await s.sync())).toEqual({ ...NOTHING, removed_on_server: ["1_lectures/02.pdf"] });
		expect(read(s.root, `${SHARED}/1_lectures/02.pdf`)).toBe("%PDF two");
		s.server.files.set("iss/1_lectures/03.pdf", "%PDF three");
		expect(summary(await s.sync())).toEqual({ ...NOTHING, added: ["1_lectures/03.pdf"] });
	});

	it("should_not_touch_the_subjects_own_list", async () => {
		const s = await setup();
		await s.engine.addSection(SEM, "ISS", "Lectures");
		await s.engine.addItem(SEM, "ISS", "lectures", "note", "Own");
		put(s.root, `${DIR}/loose.txt`, "untracked");
		const manifest = read(s.root, `${DIR}/ISS.toml`);
		const before = await s.engine.listItems(SEM, "ISS");
		await s.sync({ recordings: true });
		expect(read(s.root, `${DIR}/ISS.toml`)).toBe(manifest);
		expect(await s.engine.listItems(SEM, "ISS")).toEqual(before);
		const own = { semester: SEM, folder: DIR };
		const plan = await s.engine.adoptPlan(SEM, DIR);
		await s.engine.adoptApply({ ...own, baseSha256: plan.base_sha256 });
		expect((await s.engine.listItems(SEM, "ISS")).items.map((i) => i.path).sort()).toEqual(["loose.txt", "own.md"]);
	});
});

describe("choices", () => {
	it("should_skip_folders_and_types_and_find_them_when_the_choice_changes", async () => {
		const s = await setup({ ...FILES, "iss/5_notes/clip.mp4": "clip" });
		const choice = { skip: ["1_lectures"] };
		const types = { allowTypes: ["doc"] as const };
		expect((await s.sync(choice, types)).added.sort()).toEqual(["5_notes/deep/er/notes.md", "readme.txt"]);
		expect(summary(await s.sync(choice, types))).toEqual(NOTHING);
		expect((await s.sync({}, types)).added.sort()).toEqual(["1_lectures/01.pdf", "1_lectures/02.pdf"]);
		expect((await s.sync()).added).toEqual(["5_notes/clip.mp4"]);
		// Files of a folder that is no longer wanted stay, and are not called removed.
		expect(summary(await s.sync(choice))).toEqual(NOTHING);
		expect(await s.paths()).toHaveLength(5);
	});

	it("should_put_recordings_into_their_own_folder", async () => {
		const s = await setup();
		expect((await s.sync({ recordings: true })).added).toContain("0_zaznamy/lecture1.mp4");
		s.server.files.set("0_zaznamy/ISS/lecture2.mp4", "more");
		const check = async () => (await checkShare(s.server.share(), join(s.root, SEM))).subjects[0]?.changed;
		expect(await check()).toBe(true);
		expect((await s.sync({ recordings: true })).added).toEqual(["0_zaznamy/lecture2.mp4"]);
		expect(await check()).toBe(false);
		expect(summary(await s.sync())).toEqual(NOTHING);
	});

	it("should_find_a_missed_change_with_a_full_check_but_not_bring_deleted_files_back", async () => {
		const s = await setup();
		await s.sync();
		await s.remove("1_lectures/02.pdf");
		// A server whose folder ETags do not follow a change below them.
		const state = JSON.parse(read(s.root, `${SHARED}/.fit-nextcloud.json`));
		s.server.files.set("iss/1_lectures/01.pdf", "%PDF new");
		const top = (await s.server.share().list("")).entries.find((e) => e.name === "iss");
		state.folders[""] = top?.etag;
		put(s.root, `${SHARED}/.fit-nextcloud.json`, JSON.stringify(state));
		expect(summary(await s.sync())).toEqual(NOTHING);
		expect(summary(await s.sync({ full: true }))).toEqual({ ...NOTHING, updated: ["1_lectures/01.pdf"] });
		expect(await s.deleted()).toEqual(["1_lectures/02.pdf"]);
	});
});

describe("deleted files", () => {
	it("should_leave_a_deleted_file_alone_until_it_is_asked_for", async () => {
		const s = await setup();
		await s.sync();
		s.server.take();
		await s.remove("1_lectures/01.pdf");
		expect(s.server.take()).toEqual([]);
		s.server.files.set("iss/1_lectures/01.pdf", "%PDF newest");
		expect(summary(await s.sync())).toEqual(NOTHING);
		expect(await s.deleted()).toEqual(["1_lectures/01.pdf"]);

		expect(summary(await s.sync({ only: ["1_lectures/01.pdf"], skip: ["1_lectures"] }))).toEqual({ ...NOTHING, added: ["1_lectures/01.pdf"] });
		expect(read(s.root, `${SHARED}/1_lectures/01.pdf`)).toBe("%PDF newest");
		expect(await s.deleted()).toEqual([]);
		expect((await s.engine.listItems(SEM, ADDRESS)).items.find((i) => i.path === "1_lectures/01.pdf")).toMatchObject({ rating: null, done: false });
		expect(summary(await s.sync())).toEqual(NOTHING);
	});

	it("should_keep_the_entry_when_the_file_is_gone_from_the_server", async () => {
		const s = await setup();
		await s.sync({ recordings: true });
		await s.remove("1_lectures/01.pdf");
		await s.remove("0_zaznamy/lecture1.mp4");
		s.server.files.delete("iss/1_lectures/01.pdf");
		const result = await s.sync({ only: ["1_lectures/01.pdf", "0_zaznamy/lecture1.mp4", "../../x.pdf", "a/.b"] });
		expect(result.added).toEqual(["0_zaznamy/lecture1.mp4"]);
		expect(result.failed.sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
			{ path: "../../x.pdf", reason: "unsafe-name" },
			{ path: "1_lectures/01.pdf", reason: "not-found" },
			{ path: "a/.b", reason: "unsafe-name" },
		]);
		expect(await s.deleted()).toEqual(["1_lectures/01.pdf"]);
	});

	it.each([false, true])("should_move_a_file_removed_on_disk_to_the_deleted_list_state_lost_%s", async (lost) => {
		const s = await setup();
		await s.sync();
		fs.rmSync(join(s.root, SHARED, "1_lectures"), { recursive: true });
		if (lost) fs.rmSync(join(s.root, SHARED, ".fit-nextcloud.json"));
		s.server.take();
		expect(summary(await s.sync())).toEqual(NOTHING);
		expect(s.server.take().filter((r) => r.startsWith("GET"))).toEqual([]);
		expect(await s.deleted()).toEqual(["1_lectures/01.pdf", "1_lectures/02.pdf"]);
		const list = await s.engine.listItems(SEM, ADDRESS);
		expect(list.sections.find((x) => x.id === list.shared?.deleted[0]?.section)?.title).toBe("1_lectures");
		expect(await s.paths()).toEqual(["5_notes/deep/er/notes.md", "readme.txt"]);
	});

	it("should_take_a_file_that_came_back_off_the_deleted_list", async () => {
		const s = await setup();
		await s.sync();
		await s.remove("readme.txt");
		put(s.root, `${SHARED}/readme.txt`, "root file");
		expect(summary(await s.sync())).toEqual(NOTHING);
		expect(await s.deleted()).toEqual([]);
		expect(await s.paths()).toContain("readme.txt");
	});

	it("should_record_a_deleted_companion_and_keep_the_note", async () => {
		const s = await setup({ "iss/a.md": "# A", "iss/a.pdf": "%PDF" });
		await s.sync();
		expect(await s.paths()).toEqual(["a.md"]);
		fs.rmSync(join(s.root, SHARED, "a.pdf"));
		await s.sync();
		expect(await s.deleted()).toEqual(["a.pdf"]);
		expect(await s.paths()).toEqual(["a.md"]);
		fs.rmSync(join(s.root, SHARED, "a.md"));
		await s.sync({ only: ["a.pdf"] });
		expect(await s.deleted()).toEqual(["a.md"]);
		expect(await s.paths()).toEqual(["a.pdf"]);
	});
});

describe("interruptions and errors", () => {
	it("should_keep_finished_files_after_a_cancel_and_continue_later", async () => {
		const s = await setup();
		const controller = new AbortController();
		s.server.handler = (request, _response, path) => {
			if (request.method !== "GET" || path !== "iss/readme.txt") return false;
			setTimeout(() => controller.abort(), 200);
			return true;
		};
		await expect(s.sync({}, {}, {}, controller.signal)).rejects.toThrow("import: cancelled");
		const kept = await s.paths();
		expect(kept).toEqual(["1_lectures/01.pdf", "1_lectures/02.pdf", "5_notes/deep/er/notes.md"]);
		s.server.handler = () => false;
		s.server.take();
		expect((await s.sync()).added).toEqual(["readme.txt"]);
		expect(s.server.take().filter((r) => r.startsWith("GET"))).toEqual(["GET iss/readme.txt"]);
	});

	it("should_not_call_a_folder_up_to_date_before_its_files_are_there", async () => {
		const s = await setup();
		let early: ReturnType<typeof readState> = null;
		s.server.handler = async (request, _response, path) => {
			if (request.method === "GET" && path === "iss/readme.txt") {
				await new Promise((resolve) => setTimeout(resolve, 200));
				early = readState(join(s.root, SHARED));
			}
			return false;
		};
		await s.sync();
		// What a killed process would have left behind.
		expect([...((early as ReturnType<typeof readState>)?.folders.keys() ?? [])]).not.toContain("");
		expect(readState(join(s.root, SHARED))?.folders.has("")).toBe(true);
	});

	it("should_go_on_after_one_bad_file_and_try_it_again_next_time", async () => {
		const s = await setup();
		s.server.handler = (request, response, path) => {
			if (request.method !== "GET" || path !== "iss/1_lectures/01.pdf") return false;
			response.writeHead(200).end("cut");
			return true;
		};
		const result = await s.sync();
		expect(result.added).toHaveLength(3);
		expect(result.failed).toEqual([{ path: "1_lectures/01.pdf", reason: "size-mismatch" }]);
		expect(fs.existsSync(join(s.root, SHARED, "1_lectures/01.pdf"))).toBe(false);
		s.server.handler = () => false;
		expect((await s.sync()).added).toEqual(["1_lectures/01.pdf"]);
	});

	it("should_fail_only_when_nothing_could_be_downloaded", async () => {
		const s = await setup();
		s.server.handler = (request, response) => {
			if (request.method !== "GET") return false;
			response.writeHead(500).end();
			return true;
		};
		await expect(s.sync()).rejects.toThrow("nothing could be downloaded");
	});

	it("should_stop_at_once_when_the_link_dies_in_the_middle", async () => {
		const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`iss/f${i}.pdf`, `${i}`]));
		const s = await setup(many);
		let served = 0;
		s.server.handler = (request, response) => {
			if (request.method !== "GET" || ++served <= 10) return false;
			response.writeHead(403).end();
			return true;
		};
		await expect(s.sync()).rejects.toThrow("nextcloud: link-refused");
		expect(served).toBeLessThan(20);
		expect(await s.paths()).toHaveLength(10);
	});

	it("should_refuse_a_full_disk_and_a_folder_the_user_made", async () => {
		const s = await setup();
		const tight = syncShared(
			s.server.share(), s.root, SEM, "ISS", { skip: [], recordings: false }, { maxFileBytes: 1_000_000n },
			{ event() {}, cancelled: () => false }, () => 1_000_000_010,
		);
		await expect(tight).rejects.toThrow("not enough disk space: 0.0 GB to download, 1.0 GB free");
		expect(s.server.take().filter((r) => r.startsWith("GET"))).toEqual([]);
		expect((await s.sync()).added).toHaveLength(4);

		const other = await setup();
		put(other.root, `${SHARED}/mine.txt`, "mine");
		await expect(other.sync()).rejects.toThrow("was not made by FIT Tracker");
		expect(snapshot(join(other.root, SHARED))).toEqual({ "mine.txt": "mine" });
		expect(other.server.requests).toEqual([]);
	});

	it("should_never_let_a_server_file_replace_the_list_or_the_state", async () => {
		const s = await setup({ ...FILES, "iss/ISS.toml": "code = 'X'", "iss/iss.toml": "x", "iss/.fit-nextcloud.json": "{}", "iss/0_zaznamy/a.mp4": "x", "iss/1_lectures/cfg.toml": "ok" });
		const result = await s.sync();
		expect(result.skipped.map((x) => `${x.path} ${x.reason}`).sort()).toEqual(["0_zaznamy reserved-name", "ISS.toml reserved-name", "iss.toml reserved-name"]);
		expect(result.added).toContain("1_lectures/cfg.toml");
		expect(read(s.root, `${SHARED}/ISS.toml`)).toContain('title = "Shared materials"');
	});

	it("should_report_missing_and_ambiguous_folders_and_too_large_files", async () => {
		const s = await setup({ "ial/x": "x" });
		await expect(s.sync()).rejects.toThrow("nextcloud: no-folder");
		expect(fs.existsSync(join(s.root, SHARED))).toBe(false);
		s.server.files.set("iss/a.pdf", "%PDF");
		s.server.files.set("iss/big.pdf", "x".repeat(50));
		expect((await s.sync({}, { maxFileBytes: 10n })).skipped).toEqual([{ path: "big.pdf", reason: "too-large" }]);
		s.server.files.set("I-SS/b.pdf", "%PDF");
		await expect(s.sync()).rejects.toThrow("nextcloud: ambiguous-folder: iss, I-SS");
	});

	it("should_not_leave_the_token_anywhere", async () => {
		const s = await setup();
		const result = await s.sync({ recordings: true });
		await s.remove("readme.txt");
		const everything = JSON.stringify([snapshot(s.root), result, s.events, await s.engine.listItems(SEM, ADDRESS)]);
		expect(everything).not.toContain(TOKEN);
		expect(everything).not.toContain("127.0.0.1");
	});
});

describe("checks", () => {
	it("should_answer_for_every_subject_of_the_semester_with_two_requests", async () => {
		const s = await setup({ ...FILES, "kpo-z/a": "a" });
		await s.engine.createSubject(SEM, "KPOZ", "Project");
		await s.engine.createSubject(SEM, "IFJ", "Languages");
		const check = async () => {
			s.server.take();
			const found = await checkShare(s.server.share(), join(s.root, SEM));
			expect(s.server.take()).toEqual(["PROPFIND ", "PROPFIND 0_zaznamy"]);
			return found;
		};
		const first = await check();
		expect(first.folders).toContainEqual({ name: "kpo-z", size: 1 });
		expect(first).toEqual({
			folders: expect.objectContaining({ length: 4 }),
			subjects: [
				{ code: "IFJ", folders: [], synced: false, changed: false },
				{ code: "ISS", folders: ["iss"], synced: false, changed: true },
				{ code: "KPOZ", folders: ["kpo-z"], synced: false, changed: true },
			],
		});
		await s.sync();
		expect((await check()).subjects[1]).toEqual({ code: "ISS", folders: ["iss"], synced: true, changed: false });
		s.server.files.set("iss/new.pdf", "x");
		expect((await check()).subjects[1]?.changed).toBe(true);
	});

	it("should_show_what_can_be_chosen", async () => {
		const s = await setup();
		expect(await checkSubject(s.server.share(), "ISS", s.root)).toEqual({
			folder: "iss",
			folders: [{ name: "1_lectures", size: 18 }, { name: "5_notes", size: 13 }],
			loose: 9,
			recordings: 5,
			free: expect.any(Number),
		});
	});
});

describe("one folder for all shared materials", () => {
	const APART = "Nextcloud/ISS";
	const FULL = { skip: [], recordings: false };
	const at = (root: string) => fs.readdirSync(join(root)).sort();

	it("should_put_a_new_subject_there_and_find_it_like_one_in_its_subject_folder", async () => {
		const s = await setup();
		const own = snapshot(join(s.root, DIR));
		expect((await s.sync({ separate: true })).folder).toBe(join(s.root, APART));
		expect(snapshot(join(s.root, DIR))).toEqual(own);
		expect(await s.paths()).toEqual(["1_lectures/01.pdf", "1_lectures/02.pdf", "5_notes/deep/er/notes.md", "readme.txt"]);

		// The rest of the program neither knows nor needs the choice.
		const [first] = (await s.engine.listItems(SEM, ADDRESS)).items;
		await s.engine.rate({ semester: SEM, subject: ADDRESS, item: first?.id as string }, 4);
		expect((await checkShare(s.server.share(), join(s.root, SEM))).subjects[0]).toMatchObject({ synced: true, changed: false });
		await s.remove("readme.txt");
		expect((await s.sync()).added).toEqual([]);
		expect(await s.deleted()).toEqual(["readme.txt"]);
		expect((await s.sync({ only: ["readme.txt"] })).added).toEqual(["readme.txt"]);
		expect(fs.existsSync(join(s.root, SHARED))).toBe(false);
	});

	it("should_leave_files_where_they_are", async () => {
		const s = await setup();
		await s.sync();
		s.server.files.set("iss/new.pdf", "new");
		expect((await s.sync({ separate: true })).added).toEqual(["new.pdf"]);
		expect(at(s.root)).toEqual(["2026-2027"]);
		// Moved by hand, or by the plugin: one rename, and nothing downloads again.
		fs.mkdirSync(join(s.root, "Nextcloud"));
		fs.renameSync(join(s.root, SHARED), join(s.root, APART));
		s.server.take();
		expect(await s.sync()).toMatchObject({ added: [], updated: [], removed_on_server: [] });
		expect(s.server.take().filter((r) => r.startsWith("GET"))).toEqual([]);
	});

	it("should_take_subjects_that_the_semester_does_not_have", async () => {
		const s = await setup();
		const sync = (code: string) => syncShared(s.server.share(), s.root, SEM, code, FULL, { maxFileBytes: 1_000_000n }, { event() {}, cancelled: () => false }, PLENTY);
		expect((await sync("IAL")).added).toEqual(["other.pdf"]);
		expect((await s.engine.listItems(SEM, "IAL/Nextcloud")).items.map((i) => i.path)).toEqual(["other.pdf"]);
		expect((await s.engine.listSubjects(SEM)).map((x) => x.code)).toEqual(["ISS"]);
		await expect(sync("IDM")).rejects.toThrow("nextcloud: no-folder");
		await expect(s.engine.listItems(SEM, "../IAL/Nextcloud")).rejects.toThrow("code must be uppercase");
		expect(at(join(s.root, "Nextcloud"))).toEqual(["IAL"]);
		expect((await checkShare(s.server.share(), join(s.root, SEM))).subjects.map((x) => [x.code, x.synced, x.changed])).toEqual([["ISS", false, true], ["IAL", true, false]]);

		// The subject may come later: its materials are found where they are.
		await s.engine.createSubject(SEM, "IAL", "Algorithms");
		expect((await s.engine.listItems(SEM, "IAL/Nextcloud")).items).toHaveLength(1);
		expect((await sync("IAL")).added).toEqual([]);
	});

	it("should_not_take_over_a_folder_the_user_made", async () => {
		const s = await setup();
		put(s.root, `${APART}/mine.pdf`, "mine");
		await expect(s.sync({ separate: true })).rejects.toThrow("was not made by FIT Tracker");
		await expect(s.engine.listItems(SEM, ADDRESS)).rejects.toThrow("no shared materials yet");
		expect(snapshot(join(s.root, "Nextcloud"))).toEqual({ "ISS/mine.pdf": "mine" });
	});
});

describe("listShared", () => {
	it("should_name_every_file_a_sync_could_store_and_download_none", async () => {
		const s = await setup({ ...FILES, "iss/0_zaznamy/own.txt": "x", "iss/ISS.toml": "x", "iss/10.txt": "ten", "iss/9.txt": "nine" });
		const found = await listShared(s.server.share(), "ISS");
		expect(found.folder).toBe("iss");
		expect(found.files).toEqual([
			{ path: "1_lectures/01.pdf", size: 8 }, { path: "1_lectures/02.pdf", size: 8 }, { path: "5_notes/deep/er/notes.md", size: 11 },
			{ path: "9.txt", size: 4 }, { path: "10.txt", size: 3 }, { path: "readme.txt", size: 9 },
		]);
		expect(s.server.take().filter((r) => !r.startsWith("PROPFIND"))).toEqual([]);
		await s.sync();
		expect(await s.paths()).toEqual(expect.arrayContaining(found.files.map((f) => f.path)));
		await expect(listShared(s.server.share(), "IDM")).rejects.toThrow("nextcloud: no-folder");
	});
});
