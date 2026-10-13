import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ImportEvent } from "../../src/contract";
import { Engine, EngineError } from "../../src/engine/engine";
import { sha256Hex } from "../../src/engine/storage/adopt-scan";
import { makeRoot, put, read, snapshot, SEM } from "./helpers";

function populate(root: string, folder: string): void {
	const base = `${SEM}/${folder}`;
	put(root, `${base}/readme.txt`, "root file");
	put(root, `${base}/intro.md`, "# Intro\n");
	put(root, `${base}/intro.pdf`, "%PDF intro");
	put(root, `${base}/lectures/10 Graphs.pdf`, "%PDF 10");
	put(root, `${base}/lectures/2 Lists.pdf`, "%PDF 2");
	put(root, `${base}/labs/a/task.md`, "a");
	put(root, `${base}/labs/b/task.md`, "b");
	put(root, `${base}/.obsidian/app.json`, "{}");
	put(root, `${base}/.fit-state.toml`, "x = 1\n");
	put(root, `${base}/lectures/.hidden.pdf`, "hidden");
	symlinkSync("/etc/hostname", join(root, base, "link.txt"));
}

async function failure(promise: Promise<unknown>): Promise<EngineError> {
	try {
		await promise;
	} catch (error) {
		if (error instanceof EngineError) return error;
		throw error;
	}
	throw new Error("expected EngineError");
}

describe("adopt", () => {
	it("plans without writing, needs a code, then applies and indexes natural-sorted items", async () => {
		const root = makeRoot();
		populate(root, "Algoritmy");
		const folder = `${SEM}/Algoritmy`;
		const engine = new Engine({ root });
		const before = snapshot(root);

		const plan = await engine.adoptPlan(SEM, folder);
		expect(plan).toMatchObject({ mode: "plan", placement: "ok", needs: ["code", "title"], manifest: null, base_sha256: null });
		expect(plan.added).toBeUndefined();
		expect(plan.existing).toEqual({ items: 0, rated: 0, done: 0 });
		expect(plan.sections.map((s) => [s.title, s.new])).toEqual([["labs", true], ["lectures", true], ["General", true]]);
		// Natural order, companion folded into the note, collision titled by path.
		expect(plan.items.map((i) => i.path)).toEqual([
			"labs/a/task.md",
			"labs/b/task.md",
			"lectures/2 Lists.pdf",
			"lectures/10 Graphs.pdf",
			"intro.md",
			"readme.txt",
		]);
		expect(plan.items.map((i) => i.title).slice(0, 2)).toEqual(["task", "labs/b/task.md"]);
		expect(plan.items[4]).toMatchObject({ kind: "note", companions: ["intro.pdf"] });
		expect(plan.items[2]?.kind).toBe("file");
		const skipped = plan.skipped.map((s) => s.path);
		expect(skipped).toEqual(expect.arrayContaining([".obsidian", ".fit-state.toml", "lectures/.hidden.pdf", "link.txt"]));
		expect(snapshot(root)).toEqual(before);

		expect((await failure(engine.adoptApply({ semester: SEM, folder, baseSha256: null }))).code).toBe("usage");
		expect(snapshot(root)).toEqual(before);

		const applied = await engine.adoptApply({ semester: SEM, folder, baseSha256: null, code: "IAL", title: "Algoritmy" });
		expect(applied).toMatchObject({ mode: "apply", added: { sections: 3, items: 6 } });
		expect(applied.manifest?.endsWith("Algoritmy/IAL.toml")).toBe(true);
		expect(applied.base_sha256).toBe(sha256Hex(readFileSync(applied.manifest ?? "")));

		const after = snapshot(root);
		delete after[`${folder}/IAL.toml`];
		expect(after).toEqual(before);

		const listed = await engine.listItems(SEM, "IAL");
		expect(listed.subject.title).toBe("Algoritmy");
		expect(listed.sections.map((s) => s.title)).toEqual(["labs", "lectures", "General"]);
		const intro = listed.items.find((i) => i.path === "intro.md");
		expect(intro).toMatchObject({ section: "general", companions: ["intro.pdf"], status: "TRACKED" });
		expect(listed.untracked).not.toContain("intro.pdf");

		const again = await engine.adoptPlan(SEM, folder);
		expect(again).toMatchObject({ needs: [], items: [], existing: { items: 6 } });
	});

	it("infers code and title from the folder name", async () => {
		const root = makeRoot();
		put(root, `${SEM}/IZP-Programovani-v-C/a.md`, "a");
		const engine = new Engine({ root });
		const folder = `${SEM}/IZP-Programovani-v-C`;
		expect(await engine.adoptPlan(SEM, folder)).toMatchObject({ needs: [], code: "IZP", title: "Programovani v C" });
		await engine.adoptApply({ semester: SEM, folder });
		expect((await engine.listItems(SEM, "IZP")).items).toHaveLength(1);
	});

	it("only appends to an existing manifest, and a second apply is a no-op", async () => {
		const root = makeRoot();
		const engine = new Engine({ root });
		await engine.createSubject(SEM, "IAL", "Algoritmy");
		await engine.addSection(SEM, "IAL", "Week");
		await engine.addItem(SEM, "IAL", "week", "task", "Own");
		const ref = { semester: SEM, subject: "IAL", item: "manual-1" };
		await engine.rate(ref, 7);
		await engine.setDone(ref, true);
		const folder = `${SEM}/IAL-Algoritmy`;
		put(root, `${folder}/Week/slides.pdf`, "%PDF");
		put(root, `${folder}/notes.md`, "mine\n");

		const plan = await engine.adoptPlan(SEM, folder);
		expect(plan).toMatchObject({ needs: [], existing: { items: 1, rated: 1, done: 1 } });
		expect(plan.sections).toEqual([{ title: "Week", new: false }, { title: "General", new: true }]);
		const manifest = readFileSync(plan.manifest ?? "");

		const applied = await engine.adoptApply({ semester: SEM, folder, baseSha256: plan.base_sha256 });
		expect(applied.added).toEqual({ sections: 1, items: 2 });
		const after = readFileSync(applied.manifest ?? "");
		expect(after.equals(manifest)).toBe(false);

		const own = (await engine.listItems(SEM, "IAL")).items;
		expect(own[0]).toMatchObject({ id: "manual-1", rating: 7, done: true });
		expect(own).toHaveLength(3);

		const second = await engine.adoptApply({ semester: SEM, folder, baseSha256: applied.base_sha256 });
		expect(second).toMatchObject({ added: { sections: 0, items: 0 }, items: [], base_sha256: applied.base_sha256 });
		expect(readFileSync(second.manifest ?? "").equals(after)).toBe(true);
	});

	it("rejects stale or malformed base hashes", async () => {
		const root = makeRoot();
		const engine = new Engine({ root });
		await engine.createSubject(SEM, "IAL", "Algoritmy");
		const folder = `${SEM}/IAL-Algoritmy`;
		const plan = await engine.adoptPlan(SEM, folder);
		const manifest = plan.manifest ?? "";
		writeFileSync(manifest, `${readFileSync(manifest, "utf8")}# edited meanwhile\n`);
		const edited = readFileSync(manifest);

		const stale = await failure(engine.adoptApply({ semester: SEM, folder, baseSha256: plan.base_sha256 }));
		expect(stale.code).toBe("conflict");
		expect(stale.message).toContain("changed since read; retry");
		expect((await failure(engine.adoptApply({ semester: SEM, folder, baseSha256: "abc" }))).code).toBe("usage");
		// A manifest that appeared after planning an empty folder is also a conflict.
		expect((await failure(engine.adoptApply({ semester: SEM, folder, baseSha256: null }))).code).toBe("conflict");
		expect(readFileSync(manifest).equals(edited)).toBe(true);
	});

	it("reports a suggested path for a folder outside the semester and rejects bad folders", async () => {
		const root = makeRoot();
		put(root, "Loose/IAL-notes/a.md", "a");
		const engine = new Engine({ root });
		const plan = await engine.adoptPlan(SEM, "Loose/IAL-notes");
		expect(plan.placement).toBe("outside-semester");
		expect(plan.suggested_path?.endsWith("2026-2027/winter/IAL-notes")).toBe(true);
		for (const bad of ["../x", "/tmp", "missing-dir"]) await failure(engine.adoptPlan(SEM, bad));
	});

	it("streams scan, index and commit events, and stops on abort", async () => {
		const root = makeRoot();
		const folder = `${SEM}/IAL-Algoritmy`;
		put(root, `${folder}/a.md`, "a");
		const engine = new Engine({ root });
		const events: ImportEvent[] = [];
		await engine.adoptEvents({ semester: SEM, folder, apply: true, baseSha256: null }, (e) => events.push(e));
		const names = events.map((e) => `${e.event}:${e.phase}`);
		const first = (name: string): number => names.indexOf(name);
		expect(first("phase:scan")).toBeLessThan(first("phase:index"));
		expect(first("phase:index")).toBeLessThan(first("phase:commit"));
		expect(first("phase:commit")).toBeLessThan(first("count:commit"));
		expect(events.every((e) => e.v === 1)).toBe(true);

		const controller = new AbortController();
		controller.abort();
		const cancelled = await failure(engine.adoptEvents({ semester: SEM, folder, apply: false }, () => {}, { signal: controller.signal }));
		expect(cancelled.code).toBe("cancelled");
		expect(read(root, `${folder}/a.md`)).toBe("a");
	});
});
