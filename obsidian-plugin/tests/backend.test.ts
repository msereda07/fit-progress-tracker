import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Backend, BackendError } from "../src/backend";

const BIN = process.env.FPT_BIN ?? "/tmp/opencode/fpt-head/target/debug/fit-progress-tracker";
const SEMESTER = "2026-2027/winter";

describe("links against the real CLI", () => {
	it("lists no unresolved links for a subject without imported notes", async () => {
		const root = await mkdtemp(join(tmpdir(), "fit-tracker-links-"));
		try {
			const backend = new Backend({ binary: BIN, root, timeoutMs: 20_000 });
			await backend.createSubject(SEMESTER, "ILN", "Links");
			const result = await backend.links(SEMESTER, "ILN");
			expect(result.notes).toEqual([]);
			expect(result.manifest).toMatch(/ILN\.toml$/);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

describe("Backend against the real CLI", () => {
	let root: string;
	let backend: Backend;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "fit-tracker-plugin-"));
		backend = new Backend({ binary: BIN, root, timeoutMs: 20_000 });
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("round-trips subject, section, item, rated subtasks and idempotent done", async () => {
		const created = await backend.createSubject(SEMESTER, "IAL", "Algorithms");
		expect(created.manifest).toMatch(/IAL\.toml$/);
		expect(await backend.listSemesters()).toEqual([SEMESTER]);

		const section = await backend.addSection(SEMESTER, "IAL", "Week");
		const added = await backend.addItem(SEMESTER, "IAL", section.id, "note", "Spec");
		expect(added.id).toBe("manual-1");

		const ref = { semester: SEMESTER, subject: "IAL", section: section.id, item: added.id };
		const first = await backend.addSubtask(ref, "Read", 3);
		expect(first.progress).toMatchObject({ rated_items: 1, total_weight: 3, percent: 0 });
		const second = await backend.addSubtask(ref, "Write", 7);
		expect(second.progress).toMatchObject({ rated_items: 2, total_weight: 10, completed_weight: 0 });

		const doneRef = { ...ref, item: "1.1" };
		const done = await backend.setDone(doneRef, true);
		expect(done).toMatchObject({ done: true, progress: { completed_weight: 3, percent: 30 } });
		const bytes = await readFile(created.manifest, "utf8");
		const again = await backend.setDone(doneRef, true);
		expect(again).toMatchObject({ done: true, progress: { completed_weight: 3, percent: 30 } });
		expect(await readFile(created.manifest, "utf8")).toBe(bytes);

		const snapshot = await backend.listItems(SEMESTER, "IAL");
		expect(snapshot.subject).toMatchObject({ code: "IAL", title: "Algorithms", manifest: created.manifest });
		expect(snapshot.sections).toEqual([{ id: section.id, title: "Week", path: null, source_url: null }]);
		expect(snapshot.progress).toMatchObject({ rated_items: 2, unrated_items: 0, completed_weight: 3, total_weight: 10, percent: 30 });

		expect(snapshot.items).toHaveLength(1);
		const [root_item] = snapshot.items;
		expect(root_item).toMatchObject({
			id: "manual-1",
			address: "manual-1",
			number: "1",
			section: section.id,
			kind: "note",
			title: "Spec",
			state: "working",
			done: false,
			rating: null,
			attachments: [],
		});
		expect(root_item.progress).toMatchObject({ completed_weight: 3, total_weight: 10, percent: 30 });
		expect(root_item.subtasks.map((s) => [s.address, s.number, s.rating, s.state, s.id, s.progress])).toEqual([
			["manual-1/Read", "1.1", 3, "done", null, null],
			["manual-1/Write", "1.2", 7, "not done", null, null],
		]);

		const subjects = await backend.listSubjects(SEMESTER);
		expect(subjects).toHaveLength(1);
		expect(subjects[0]).toMatchObject({ code: "IAL", moodle_source_id: null, progress: { percent: 30 } });
	});

	it("throws a typed usage error", async () => {
		const error = await backend.run("rate", ["--bogus"]).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(BackendError);
		expect(error).toMatchObject({ code: "usage", command: "rate" });
	});

	it("throws a typed failed error", async () => {
		const error = await backend
			.rate({ semester: SEMESTER, subject: "IAL", item: "no-such-item" }, 5)
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(BackendError);
		expect(error).toMatchObject({ code: "failed", command: "rate" });
		expect((error as BackendError).message).toContain("no-such-item");
	});

	it("reports a missing binary as a spawn error", async () => {
		const missing = new Backend({ binary: join(root, "missing-binary"), root });
		await expect(missing.listSemesters()).rejects.toMatchObject({ code: "spawn" });
	});
});

// ---- adopt and streaming (--events) ----

import { existsSync } from "fs";
import { chmod, mkdir, writeFile } from "fs/promises";
import type { ImportEvent } from "../src/contract";

// The fixtures live in the crate's tests/, above the plugin. Walk up from here (the plugin dir may be
// reachable through a symlink, so a fixed ../.. is not reliable).
function findFixtures(): string {
	let dir = __dirname;
	for (;;) {
		const candidate = join(dir, "tests", "fixtures", "moodle");
		if (existsSync(join(candidate, "ial-course.html"))) return candidate;
		const parent = join(dir, "..");
		if (parent === dir) throw new Error("tests/fixtures/moodle not found above " + __dirname);
		dir = parent;
	}
}
const FIXTURES = findFixtures();
const ADOPT_SEMESTER = "2026-2027/winter";

async function put(base: string, relative: string, content: string): Promise<void> {
	const target = join(base, relative);
	await mkdir(join(target, ".."), { recursive: true });
	await writeFile(target, content);
}

/** Same layout as tests/support/mod.rs collection(): a saved Moodle course with sections and PDFs. */
async function saveCollection(base: string): Promise<string> {
	const fixture = (name: string) => readFile(join(FIXTURES, name), "utf8");
	await put(base, "course.html", await fixture("ial-course.html"));
	await put(base, "Přednášky/section.html", await fixture("ial-section.html"));
	await put(base, "Přednášky/Prezentace k přednáškám/activity.html", await fixture("ial-presentations.html"));
	await put(base, "Domácí úlohy/Zadání_1_domácí_úlohy/activity.html", await fixture("ial-assignment.html"));
	for (const name of ["01_2026_Uvod_a_slozitost.pdf", "02_2026_ADT_seznamy.pdf", "03_2026_Zasobnik_fronta.pdf"]) {
		await put(base, `Přednášky/Prezentace k přednáškám/${name}`, `%PDF-1.4\n${name}\n`);
	}
	return join(base, "course.html");
}

describe("adopt and streaming against the real CLI", () => {
	let root: string;
	let backend: Backend;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "fit-tracker-start-"));
		backend = new Backend({ binary: BIN, root, timeoutMs: 20_000 });
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("plans, applies and re-applies adopt on a folder", async () => {
		const folder = join(ADOPT_SEMESTER, "IAL-Algoritmy");
		await put(root, join(folder, "lectures/intro.md"), "# intro\n");
		await put(root, join(folder, "lectures/intro.pdf"), "%PDF-1.4\n");
		await put(root, join(folder, "notes.md"), "# notes\n");

		const plan = await backend.adoptPlan(ADOPT_SEMESTER, folder);
		expect(plan).toMatchObject({
			mode: "plan",
			manifest: null,
			base_sha256: null,
			placement: "ok",
			needs: [],
			code: "IAL",
			title: "Algoritmy",
		});
		expect(plan.items.map((i) => i.path).sort()).toEqual(["lectures/intro.md", "notes.md"]);
		expect(plan.items.find((i) => i.path === "lectures/intro.md")?.companions).toEqual(["lectures/intro.pdf"]);

		const applied = await backend.adoptApply({ semester: ADOPT_SEMESTER, folder, baseSha256: plan.base_sha256 });
		expect(applied).toMatchObject({ mode: "apply", added: { items: 2 } });
		expect(applied.manifest).toMatch(/IAL\.toml$/);
		expect(applied.base_sha256).toMatch(/^[0-9a-f]{64}$/);
		expect((await backend.listSubjects(ADOPT_SEMESTER)).map((s) => s.code)).toEqual(["IAL"]);

		const again = await backend.adoptApply({ semester: ADOPT_SEMESTER, folder, baseSha256: applied.base_sha256 });
		expect(again.added).toEqual({ sections: 0, items: 0 });

		const stale = await backend
			.adoptApply({ semester: ADOPT_SEMESTER, folder, baseSha256: null })
			.catch((e: unknown) => e);
		expect(stale).toBeInstanceOf(BackendError);
		expect(stale).toMatchObject({ code: "conflict", command: "adopt" });
	});

	it("asks for code and title when the folder name does not say, then applies them", async () => {
		const folder = join(ADOPT_SEMESTER, "misc");
		await put(root, join(folder, "a.md"), "# a\n");
		const plan = await backend.adoptPlan(ADOPT_SEMESTER, folder);
		expect(plan.needs).toEqual(["code", "title"]);

		const refused = await backend
			.adoptApply({ semester: ADOPT_SEMESTER, folder, baseSha256: plan.base_sha256 })
			.catch((e: unknown) => e);
		expect(refused).toMatchObject({ code: "usage" });

		const applied = await backend.adoptApply({
			semester: ADOPT_SEMESTER,
			folder,
			baseSha256: plan.base_sha256,
			code: "MISC",
			title: "Misc subject",
		});
		expect(applied).toMatchObject({ code: "MISC", title: "Misc subject", added: { items: 1 } });
	});

	it("flags a folder outside the semester", async () => {
		await put(root, "elsewhere/IFJ/a.md", "# a\n");
		const plan = await backend.adoptPlan(ADOPT_SEMESTER, "elsewhere/IFJ");
		expect(plan.placement).toBe("outside-semester");
		expect(plan.suggested_path).toContain(join(ADOPT_SEMESTER, "IFJ"));
	});

	it("streams adopt events before one final envelope", async () => {
		const folder = join(ADOPT_SEMESTER, "INP-Computers");
		await put(root, join(folder, "x/a.md"), "# a\n");
		await put(root, join(folder, "x/b.md"), "# b\n");
		const events: ImportEvent[] = [];
		const run = backend.adoptEvents({ semester: ADOPT_SEMESTER, folder, apply: false }, (e) => events.push(e));
		const { result } = await run.done;
		expect(result.mode).toBe("plan");
		expect(events.map((e) => (e.event === "phase" ? `phase:${e.phase}` : `${e.event}:${e.phase}`))).toEqual(
			expect.arrayContaining(["phase:scan", "count:scan", "phase:index", "count:index"]),
		);
		for (const event of events) expect(event.v).toBe(1);
	});

	it("imports a saved page with events, then exactly one envelope", async () => {
		const input = await mkdtemp(join(tmpdir(), "fit-tracker-saved-"));
		try {
			const html = await saveCollection(input);
			const events: ImportEvent[] = [];
			const destination = join(root, ADOPT_SEMESTER, "IALSAVED");
			const run = backend.importSaved(html, destination, (e) => events.push(e), { code: "IAL" });
			const { result } = await run.done;
			expect(result.mode).toBe("offline");
			expect(result.manifest).toMatch(/IAL\.toml$/);
			expect(events.length).toBeGreaterThan(0);
			expect(events[0]).toMatchObject({ event: "phase", phase: "pages" });
			expect(events.find((event) => event.event === "count" && event.phase === "publish"))
				.toMatchObject({ done: result.work_items, total: result.work_items });
			expect(events.filter((event) => event.event === "file")).toHaveLength(3);
			expect(events.filter((event) => event.event === "file").every((event) => event.outcome === "downloaded")).toBe(true);
		} finally {
			await rm(input, { recursive: true, force: true });
		}
	});

	it("cancel during adopt yields a cancelled error or a completed envelope, never a hang", async () => {
		const folder = join(ADOPT_SEMESTER, "BIGONE");
		for (let i = 0; i < 300; i += 1) await put(root, join(folder, `s${i % 5}`, `f${i}.md`), `# ${i}\n`);
		let cancelled = false;
		const run = backend.adoptEvents({ semester: ADOPT_SEMESTER, folder, apply: false }, () => {
			if (!cancelled) {
				cancelled = true;
				run.cancel();
			}
		});
		const outcome = await run.done.then(
			(r) => r.result.mode,
			(e: unknown) => (e instanceof BackendError ? e.code : "other"),
		);
		expect(cancelled).toBe(true);
		expect(["plan", "cancelled"]).toContain(outcome);
	});

	it("cancel right after spawning a saved import settles with cancelled or the envelope", async () => {
		const input = await mkdtemp(join(tmpdir(), "fit-tracker-saved-"));
		try {
			const html = await saveCollection(input);
			const run = backend.importSaved(html, join(root, ADOPT_SEMESTER, "IALCANCEL"), () => {}, { code: "IAL" });
			run.cancel();
			const outcome = await run.done.then(
				() => "completed",
				(e: unknown) => (e instanceof BackendError ? e.code : "other"),
			);
			expect(["completed", "cancelled"]).toContain(outcome);
		} finally {
			await rm(input, { recursive: true, force: true });
		}
	});

	it("force-kills a process that ignores cancel after the grace period", async () => {
		const fake = join(root, "stubborn.sh");
		await writeFile(fake, "#!/bin/sh\nprintf '%s\\n' '{\"v\":1,\"event\":\"phase\",\"phase\":\"files\"}'\nexec sleep 30\n");
		await chmod(fake, 0o755);
		const stubborn = new Backend({ binary: fake, root });
		const events: ImportEvent[] = [];
		const run = stubborn.runEvents(
			"import-moodle",
			[],
			(e) => {
				events.push(e);
				run.cancel();
			},
			{ cancelGraceMs: 200 },
		);
		await expect(run.done).rejects.toMatchObject({ code: "cancelled", command: "import-moodle" });
		expect(events).toHaveLength(1);
	});

	it("reports a process that exits without an envelope as a protocol error", async () => {
		const fake = join(root, "silent.sh");
		await writeFile(fake, "#!/bin/sh\necho 'boom' >&2\nexit 1\n");
		await chmod(fake, 0o755);
		const silent = new Backend({ binary: fake, root });
		await expect(silent.runEvents("adopt", [], () => {}).done).rejects.toMatchObject({ code: "protocol" });
	});

	it("reports a missing binary as a spawn error when streaming", async () => {
		const missing = new Backend({ binary: join(root, "missing-binary"), root });
		await expect(missing.runEvents("adopt", [], () => {}).done).rejects.toMatchObject({ code: "spawn" });
	});
});
