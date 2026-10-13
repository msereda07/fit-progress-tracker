import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Engine, EngineError } from "../../src/engine/engine";
import { makeRoot, put, read, SEM } from "./helpers";

interface Subject {
	engine: Engine;
	root: string;
	manifest: string;
}

async function subjectWithSubtasks(): Promise<Subject> {
	const root = makeRoot();
	const engine = new Engine({ root });
	const created = await engine.createSubject(SEM, "IZP", "Intro");
	expect((await engine.addSection(SEM, "IZP", "Week")).id).toBe("week");
	const added = await engine.addItem(SEM, "IZP", "week", "task", "Study");
	expect(added).toMatchObject({ id: "manual-1", note: null });
	for (const [title, rating] of [["Spec", 3], ["Impl", 4]] as const) {
		const ref = { semester: SEM, subject: "IZP", section: "week", item: "Study" };
		expect((await engine.addSubtask(ref, title, rating)).address).toBe(`Study/${title}`);
	}
	return { engine, root, manifest: created.manifest };
}

const ref = (item: string, section = "week") => ({ semester: SEM, subject: "IZP", section, item });

async function failure(promise: Promise<unknown>): Promise<EngineError> {
	try {
		await promise;
	} catch (error) {
		if (error instanceof EngineError) return error;
		throw error;
	}
	throw new Error("expected EngineError");
}

describe("study commands", () => {
	it("return the item tree and weighted progress", async () => {
		const { engine, manifest } = await subjectWithSubtasks();
		const done = await engine.setDone(ref("manual-1/Spec"), true);
		expect(done.done).toBe(true);
		expect(done.progress).toMatchObject({ completed_weight: 3, total_weight: 7, percent: 42 });

		const listed = await engine.listItems(SEM, "IZP");
		expect(listed.subject).toMatchObject({ code: "IZP", manifest });
		expect(listed.sections[0]).toMatchObject({ id: "week", path: null });
		const item = listed.items[0];
		expect(item).toMatchObject({ address: "manual-1", number: "1", status: "FILELESS", state: "working" });
		expect(item?.progress?.rated_items).toBe(2);
		expect(item?.subtasks[0]).toMatchObject({ address: "manual-1/Spec", number: "1.1", section: "week", rating: 3, done: true });
		expect(item?.subtasks[1]?.state).toBe("not done");

		const rated = await engine.rate(ref("1.2"), 5);
		expect(rated.progress.total_weight).toBe(8);
		expect(readFileSync(manifest, "utf8")).toContain("rating = 5");

		const [subject] = await engine.listSubjects(SEM);
		expect(subject).toMatchObject({ moodle_source_id: null, progress: { total_weight: 8 } });
		expect(await engine.listSemesters()).toEqual([SEM]);
	});

	it("make done idempotent and refuse to reopen a parent completed by its children", async () => {
		const { engine, manifest } = await subjectWithSubtasks();
		expect((await engine.setDone(ref("Study/Spec"), true)).done).toBe(true);
		const before = readFileSync(manifest);
		expect((await engine.setDone(ref("Study/Spec"), true)).done).toBe(true);
		expect((await engine.setDone(ref("Study"), false)).done).toBe(false);
		expect(readFileSync(manifest).equals(before)).toBe(true);

		await engine.setDone(ref("Study/Impl"), true);
		const completed = readFileSync(manifest);
		const reopen = await failure(engine.setDone(ref("Study"), false));
		expect(reopen.code).toBe("failed");
		expect(readFileSync(manifest).equals(completed)).toBe(true);
	});

	it("classify errors like the CLI envelope", async () => {
		const root = makeRoot();
		const engine = new Engine({ root });
		await engine.createSubject(SEM, "IZP", "Intro");
		const cases: [Promise<unknown>, string][] = [
			[engine.rate({ semester: SEM, subject: "IFJ", item: "x" }, 3), "failed"],
			[engine.rate({ semester: SEM, subject: "IZP", item: "x" }, 11), "usage"],
			[engine.rate({ semester: SEM, subject: "IZP", item: "x" }, 2), "failed"],
			[engine.rate({ semester: SEM, subject: "IZP", item: "" }, 2), "usage"],
			[engine.createSubject(SEM, "IZP", "Again"), "failed"],
		];
		for (const [promise, code] of cases) {
			const error = await failure(promise);
			expect({ code: error.code, message: error.message.length > 0 }).toEqual({ code, message: true });
		}
	});

	it("gives only the first subtask the parent's rating", async () => {
		const { engine } = await subjectWithSubtasks();
		await engine.addItem(SEM, "IZP", "week", "task", "Plain");
		await engine.rate(ref("Plain"), 4);
		await engine.addSubtask(ref("Plain"), "First");
		await engine.addSubtask(ref("Plain"), "Second");
		const plain = (await engine.listItems(SEM, "IZP")).items.find((i) => i.title === "Plain");
		expect(plain?.subtasks.map((s) => s.rating)).toEqual([4, null]);
	});

	it("reject duplicate titles, unknown sections and bad ratings without writing", async () => {
		const { engine, manifest } = await subjectWithSubtasks();
		const before = readFileSync(manifest);
		const section = { ...ref("Study"), section: "week" };
		const rejected = [
			engine.addSubtask(section, "Spec"),
			engine.addSubtask({ ...section, section: "nope" }, "X", 2),
			engine.addSubtask(section, "X", 0),
			engine.addSubtask(section, "X", 11),
			engine.addSubtask({ ...section, item: "Study/No such child" }, "X", 2),
			engine.addItem(SEM, "IZP", "week", "task", "Study"),
			engine.addItem(SEM, "IZP", "nope", "note", "Other"),
			engine.addSection(SEM, "IZP", "Week"),
		];
		for (const promise of rejected) await failure(promise);
		expect(readFileSync(manifest).equals(before)).toBe(true);
	});

	it("create notes for note items and keep an existing note's bytes on collision", async () => {
		const root = makeRoot();
		const engine = new Engine({ root });
		await engine.createSubject(SEM, "IZP", "Intro");
		const { id } = await engine.addSection(SEM, "IZP", "Week One");
		const note = await engine.addItem(SEM, "IZP", id, "note", "Read Me");
		const dir = `${SEM}/IZP-Intro`;
		expect(note.note).toBe(join(root, dir, "read-me.md"));
		expect(read(root, `${dir}/read-me.md`)).toBe("# Read Me\n");
		expect(read(root, `${dir}/IZP.toml`)).toContain('path = "read-me.md"');

		const manifest = readFileSync(join(root, dir, "IZP.toml"));
		await failure(engine.addItem(SEM, "IZP", id, "note", "Read Me"));
		expect(readFileSync(join(root, dir, "IZP.toml")).equals(manifest)).toBe(true);
		await failure(engine.addItem(SEM, "IZP", "missing", "note", "Other"));
		expect(existsSync(join(root, dir, "other.md"))).toBe(false);
	});

	it("register only regular subject files inside the folder", async () => {
		const root = makeRoot();
		const engine = new Engine({ root });
		await engine.createSubject(SEM, "IZP", "Intro");
		await engine.addSection(SEM, "IZP", "Week");
		put(root, `${SEM}/IZP-Intro/sub/file.txt`, "x");
		const registered = await engine.register(SEM, "IZP", "week", "File", "sub/file.txt");
		expect(registered.id).toBe("manual-1");
		for (const bad of ["../x", "IZP.toml", "sub", "missing.txt", "sub/file.txt"]) {
			await failure(engine.register(SEM, "IZP", "week", "Other", bad));
		}
		const items = (await engine.listItems(SEM, "IZP")).items;
		expect(items.map((i) => [i.path, i.status])).toEqual([["sub/file.txt", "TRACKED"]]);
	});

	it("report the manifest's last local update in subject listings", async () => {
		const { engine, root } = await subjectWithSubtasks();
		const path = join(root, SEM, "IZP-Intro", "IZP.toml");
		writeFileSync(path, `${readFileSync(path, "utf8")}[sync]\nlast_local_update = "2026-10-01T10:00:00Z"\n`);
		const listed = (await engine.listSubjects(SEM))[0]?.last_local_update;
		await engine.rate(ref("1.1"), 5);
		expect([listed, (await engine.listItems(SEM, "IZP")).subject.last_local_update]).toEqual([
			"2026-10-01T10:00:00Z",
			"2026-10-01T10:00:00Z",
		]);
	});

	it("notify after study changes and project them into notes", async () => {
		const root = makeRoot();
		const seen: string[] = [];
		const engine = new Engine({ root, onStudyChanged: async (semester, subject) => void seen.push(`${semester}:${subject}`) });
		await engine.createSubject(SEM, "IZP", "Intro");
		await engine.addSection(SEM, "IZP", "Week");
		await engine.addItem(SEM, "IZP", "week", "note", "Read");
		await engine.rate({ semester: SEM, subject: "IZP", item: "manual-1" }, 4);
		expect(seen).toEqual([`${SEM}:IZP`]);
		expect(read(root, `${SEM}/IZP-Intro/read.md`)).toBe(
			"---\nfpt_id: manual-1\nfpt_subject: IZP\nfpt_kind: item\nfpt_rating: 4\nfpt_rated: true\nfpt_done: false\nfpt_state: not done\n---\n# Read\n",
		);
	});
});
