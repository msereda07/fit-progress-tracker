import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Backend } from "../src/backend";
import type { NoteLinks } from "../src/contract";
import { SubjectStore, parseMapScope } from "../src/views/graph-data";
import { FPT_BIN, SEMESTER, put } from "./support";

const list = (code: string, title: string): string =>
	`code = "${code}"\ntitle = "${title}"\n\n[[sections]]\nid = "s"\ntitle = "Lectures"\n\n[[items]]\nid = "one"\nsection = "s"\nkind = "task"\ntitle = "One"\ndone = false\n`;

describe("SubjectStore", () => {
	let root: string;
	let backend: Backend;
	let store: SubjectStore;
	const iss = () => join(root, SEMESTER, "ISS-Signals/ISS.toml");

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "fit-tracker-store-"));
		await put(root, `${SEMESTER}/ISS-Signals/ISS.toml`, list("ISS", "Signals"));
		await put(root, `${SEMESTER}/ISS-Signals/Nextcloud/ISS.toml`, list("ISS", "Shared materials"));
		await put(root, `${SEMESTER}/IFJ-Languages/IFJ.toml`, list("IFJ", "Languages"));
		backend = new Backend({ binary: FPT_BIN, root, timeoutMs: 20_000 });
		store = new SubjectStore();
	});
	afterEach(() => rm(root, { recursive: true, force: true }));

	const readAll = async () => Promise.all((await store.listed(backend, [SEMESTER])).map((s) => store.read(backend, s, s.manifest)));

	it("lists subjects with their shared lists, and lists again only when a subject comes or goes", async () => {
		const listSubjects = vi.spyOn(backend, "listSubjects");
		const listed = await store.listed(backend, [SEMESTER]);
		expect(listed.map((s) => [s.subject, s.color])).toEqual([["IFJ", 0], ["ISS", 1], ["ISS/Nextcloud", 2]]);
		await writeFile(iss(), list("ISS", "Signals").replace("done = false", "done = true"));
		await store.listed(backend, [SEMESTER]);
		expect(listSubjects).toHaveBeenCalledTimes(1);
		await put(root, `${SEMESTER}/IAL-Algorithms/IAL.toml`, list("IAL", "Algorithms"));
		expect((await store.listed(backend, [SEMESTER])).map((s) => s.subject)).toEqual(["IAL", "IFJ", "ISS", "ISS/Nextcloud"]);
	});

	it("lists shared materials that are in one folder for all subjects, also without a subject", async () => {
		await rm(join(root, SEMESTER, "ISS-Signals/Nextcloud"), { recursive: true });
		for (const code of ["ISS", "XYZ"]) await put(root, `Nextcloud/${code}/${code}.toml`, list(code, "Shared materials"));
		expect((await store.listed(backend, [SEMESTER])).map((s) => s.subject)).toEqual(["IFJ", "ISS", "ISS/Nextcloud", "XYZ/Nextcloud"]);
		expect((await readAll()).map((s) => s.data.subject.title)).toEqual(["Languages", "Signals", "Shared materials", "Shared materials"]);
	});

	it("reads only the list that changed, tells a subject from its shared list, and never writes", async () => {
		const listItems = vi.spyOn(backend, "listItems");
		const first = await readAll();
		expect(first.map((s) => s.data.subject.title)).toEqual(["Languages", "Signals", "Shared materials"]);
		expect(await readFile(iss(), "utf8")).toBe(list("ISS", "Signals")); // no progress lines were added
		listItems.mockClear();
		await writeFile(iss(), list("ISS", "Signals").replace('title = "One"', 'title = "Two"'));
		const second = await readAll();
		expect(listItems.mock.calls.map(([, subject]) => subject)).toEqual(["ISS"]);
		expect([second[0], second[2]]).toEqual([first[0], first[2]]);
		expect(second[0]).toBe(first[0]);
		expect(second[1]!.data.items[0]!.title).toBe("Two");
	});

	it("keeps the last good list while the file is broken", async () => {
		const [entry] = (await store.listed(backend, [SEMESTER])).filter((s) => s.subject === "ISS");
		await store.read(backend, entry!, entry!.manifest);
		await writeFile(iss(), "code = ");
		const broken = await store.read(backend, entry!, entry!.manifest);
		expect(broken.error).toBeInstanceOf(Error);
		expect(broken.data.items).toHaveLength(1);
		await writeFile(iss(), list("ISS", "Signals"));
		expect((await store.read(backend, entry!, entry!.manifest)).error).toBeUndefined();
	});

	it("runs `links` again only when files or links of the subject changed", async () => {
		const notes: NoteLinks[] = [{ path: "a.md", title: "A", links: [] }];
		const links = vi.spyOn(backend, "links").mockImplementation(async () => ({ manifest: "", notes }));
		const [entry] = (await store.listed(backend, [SEMESTER])).filter((s) => s.subject === "ISS");
		const read = () => store.read(backend, entry!, entry!.manifest);
		const linked = await store.withLinks(backend, await read());
		expect(linked.links).toBe(notes);
		expect(await read()).toBe(linked);
		expect(await store.withLinks(backend, linked)).toBe(linked);
		await backend.rate({ semester: SEMESTER, subject: "ISS", section: "s", item: "one" }, 7);
		const rated = await read();
		expect([rated.data.items[0]!.rating, rated.links]).toEqual([7, notes]);
		expect(await store.withLinks(backend, rated)).toBe(rated);
		expect(links).toHaveBeenCalledTimes(1);
		await backend.addItem(SEMESTER, "ISS", "s", "note", "New");
		links.mockRejectedValueOnce(new Error("no CLI"));
		const failed = await store.withLinks(backend, await read());
		expect(failed.links).toBe(notes);
		await store.withLinks(backend, failed);
		expect(links).toHaveBeenCalledTimes(3);
	});
});

describe("saved map", () => {
	it("is read back, and anything else is not a map", () => {
		const scope = { label: "2026", semesters: [SEMESTER], subjects: [{ semester: SEMESTER, subject: "ISS/Nextcloud" }] };
		expect(parseMapScope(JSON.parse(JSON.stringify(scope)))).toEqual(scope);
		expect(parseMapScope({ ...scope, label: 1, subjects: [null, { semester: 1 }, "x"] })).toEqual({ label: SEMESTER, semesters: [SEMESTER], subjects: [] });
		for (const other of [null, {}, { semester: SEMESTER, subject: "ISS" }, { semesters: [], subjects: [] }]) expect(parseMapScope(other)).toBeNull();
	});
});
