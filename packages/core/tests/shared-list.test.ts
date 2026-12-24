// A subject's shared materials (`<CODE>/Nextcloud`): its own list, kept apart from the subject's own items.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine";
import { readState, writeState } from "../src/storage/shared";
import { makeRoot, put, read, SEM } from "./helpers";

const DIR = `${SEM}/ISS-Signals`;
const SHARED = `${DIR}/Nextcloud`;
const ADDRESS = "ISS/Nextcloud";

/** A subject with one own note and a shared list of four files; all but `mine.txt` came from the server. */
async function workspace(): Promise<{ root: string; engine: Engine }> {
	const root = makeRoot();
	const engine = new Engine({ root });
	await engine.createSubject(SEM, "ISS", "Signals");
	await engine.addSection(SEM, "ISS", "Lectures");
	await engine.addItem(SEM, "ISS", "lectures", "note", "Own note");
	put(root, `${SHARED}/1_lectures/a.pdf`, "%PDF a");
	put(root, `${SHARED}/5_notes/sum.md`, "# Notes\n");
	put(root, `${SHARED}/5_notes/sum.pdf`, "%PDF sum");
	put(root, `${SHARED}/mine.txt`, "mine");
	await engine.adoptApply({ semester: SEM, folder: SHARED, code: "ISS", title: "Shared materials" });
	const files = new Map(
		["1_lectures/a.pdf", "5_notes/sum.md", "5_notes/sum.pdf"].map((path) => {
			const text = read(root, `${SHARED}/${path}`);
			return [path, { etag: "e", size: text.length, sha256: createHash("sha256").update(text).digest("hex") }] as const;
		}),
	);
	writeState(join(root, SHARED), { filter: "", folders: new Map(), files });
	return { root, engine };
}

const items = async (engine: Engine) => (await engine.listItems(SEM, ADDRESS)).items;
const idOf = async (engine: Engine, path: string): Promise<string> => (await items(engine)).find((i) => i.path === path)?.id as string;

describe("shared list address", () => {
	it("should_list_rate_and_complete_shared_items_without_touching_the_subject", async () => {
		const { root, engine } = await workspace();
		const before = read(root, `${DIR}/ISS.toml`);
		const own = await engine.listItems(SEM, "ISS");
		expect(own.untracked).toEqual([]);
		expect(own.shared).toBeUndefined();
		expect((await items(engine)).map((i) => i.path).sort()).toEqual(["1_lectures/a.pdf", "5_notes/sum.md", "mine.txt"]);

		const item = await idOf(engine, "1_lectures/a.pdf");
		await engine.rate({ semester: SEM, subject: ADDRESS, item }, 4);
		await engine.setDone({ semester: SEM, subject: ADDRESS, item }, true);
		expect((await engine.listItems(SEM, ADDRESS)).progress).toMatchObject({ completed_weight: 4, total_weight: 4 });
		expect(read(root, `${DIR}/ISS.toml`)).toBe(before);
		expect((await engine.listSubjects(SEM)).map((s) => s.title)).toEqual(["Signals"]);
	});

	it("should_keep_shared_files_out_of_a_later_import_of_the_subject_folder", async () => {
		const { root, engine } = await workspace();
		const plan = await engine.adoptPlan(SEM, DIR);
		expect(plan.items).toEqual([]);
		expect(plan.sections.map((s) => s.title)).not.toContain("Nextcloud");
		// The state file alone is enough to recognise the folder.
		fs.rmSync(join(root, SHARED, "ISS.toml"));
		expect((await engine.adoptPlan(SEM, DIR)).items).toEqual([]);
		expect((await engine.listItems(SEM, "ISS")).untracked).toEqual([]);
	});

	it("should_still_scan_a_nextcloud_folder_the_user_made", async () => {
		const root = makeRoot();
		const engine = new Engine({ root });
		await engine.createSubject(SEM, "ISS", "Signals");
		put(root, `${SHARED}/x.pdf`, "x");
		expect((await engine.listItems(SEM, "ISS")).untracked).toEqual(["Nextcloud/x.pdf"]);
		await expect(engine.listItems(SEM, ADDRESS)).rejects.toThrow("subject has no shared materials yet: ISS");
	});

	it("should_not_write_frontmatter_into_a_shared_note", async () => {
		const { root, engine } = await workspace();
		await engine.rate({ semester: SEM, subject: ADDRESS, item: await idOf(engine, "5_notes/sum.md") }, 3);
		await engine.projectNotes(SEM, ADDRESS);
		expect(read(root, `${SHARED}/5_notes/sum.md`)).toBe("# Notes\n");
	});
});

describe("deleting a shared item", () => {
	it.each(["deleteNode", "removeItem"] as const)("should_record_every_downloadable_file_%s", async (method) => {
		const { root, engine } = await workspace();
		await engine[method](SEM, ADDRESS, await idOf(engine, "5_notes/sum.md"));
		expect(fs.existsSync(join(root, SHARED, "5_notes/sum.md"))).toBe(false);
		expect(fs.existsSync(join(root, SHARED, "5_notes/sum.pdf"))).toBe(false);
		const list = await engine.listItems(SEM, ADDRESS);
		const section = list.sections.find((s) => s.title === "5_notes")?.id;
		expect(list.shared?.deleted.map(({ path, section, size }) => ({ path, section, size }))).toEqual([
			{ path: "5_notes/sum.md", section, size: 8 },
			{ path: "5_notes/sum.pdf", section, size: 8 },
		]);
		expect(list.links).toEqual([]);
		expect(list.sections.map((s) => s.title)).toContain("5_notes");
		expect(read(root, `${SHARED}/ISS.toml`)).toContain('url = "nextcloud:5_notes/sum.md"');
	});

	it("should_not_offer_a_download_for_a_file_that_never_came_from_the_server", async () => {
		const { engine } = await workspace();
		const mine = await idOf(engine, "mine.txt");
		expect(await engine.canDownloadAgain(SEM, ADDRESS, mine)).toBe(false);
		await engine.deleteNode(SEM, ADDRESS, mine);
		expect((await engine.listItems(SEM, ADDRESS)).shared).toEqual({ deleted: [] });
	});

	it("should_know_that_a_local_edit_cannot_be_downloaded_again", async () => {
		const { root, engine } = await workspace();
		const note = await idOf(engine, "5_notes/sum.md");
		expect(await engine.canDownloadAgain(SEM, ADDRESS, note)).toBe(true);
		put(root, `${SHARED}/5_notes/sum.pdf`, "%PDF SUM");
		expect(await engine.canDownloadAgain(SEM, ADDRESS, note)).toBe(false);
	});

	it("should_still_record_a_deleted_file_when_the_state_is_lost", async () => {
		const { root, engine } = await workspace();
		put(root, `${SHARED}/.fit-nextcloud.json`, "{ damaged");
		expect(readState(join(root, SHARED))).toBeNull();
		const item = await idOf(engine, "1_lectures/a.pdf");
		expect(await engine.canDownloadAgain(SEM, ADDRESS, item)).toBe(false);
		await engine.deleteNode(SEM, ADDRESS, item);
		expect((await engine.listItems(SEM, ADDRESS)).shared?.deleted).toMatchObject([{ path: "1_lectures/a.pdf", size: 6 }]);
	});
});
