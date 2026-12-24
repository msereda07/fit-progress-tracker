// Study writes and imports of one subject are serialised by the Backend's writer queue: a study write is refused
// while an import (or adopt) of its subject runs, and imports/adopts wait for study writes. The import is a stub
// process that blocks until it is cancelled, so no test depends on timing: each step waits for an event.
import { chmod, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join, relative } from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Backend, BackendError } from "../src/backend";
import type { SessionPayload } from "../src/session-model";
import { savedImportDestination } from "../src/views/start-model";
import { WriterQueue } from "../src/writer-queue";
import { put, SEMESTER } from "./support";

const ENVELOPE =
	'{"v":1,"ok":true,"command":"import-moodle","result":{"manifest":"m","root_note":null,"work_items":0,"mode":"offline","organisation":[]},"warnings":[]}';

type Ref = { semester: string; subject: string; section: string; item: string };

describe("writer queue in the Backend", () => {
	let root: string;
	let tools: string;
	let stub: string;
	let queue: WriterQueue;
	let backend: Backend;
	let ial: { ref: Ref; folder: string; manifest: string };
	let other: { ref: Ref; folder: string };

	async function subject(code: string, on: Backend = backend) {
		const created = await on.createSubject(SEMESTER, code, code);
		const section = await on.addSection(SEMESTER, code, "Week");
		const item = await on.addItem(SEMESTER, code, section.id, "note", "Spec");
		return {
			ref: { semester: SEMESTER, subject: code, section: section.id, item: item.id },
			folder: dirname(created.manifest),
			manifest: created.manifest,
		};
	}

	/** Starts a stub import of `folder` and resolves once it holds the subject. */
	async function runningImport(folder: string) {
		let started!: () => void;
		const firstEvent = new Promise<void>((resolveEvent) => { started = resolveEvent; });
		const run = backend.importSaved("page.html", folder, () => started());
		await firstEvent;
		return run;
	}

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "fit-tracker-queue-"));
		tools = await mkdtemp(join(tmpdir(), "fit-tracker-stub-"));
		// Emits one event, then blocks on stdin until the plugin sends `cancel`, then prints a final envelope.
		stub = join(tools, "import-stub.sh");
		await writeFile(stub, `#!/bin/sh\nprintf '%s\\n' '{"v":1,"event":"phase","phase":"pages"}'\nread line\nprintf '%s\\n' '${ENVELOPE}'\n`);
		await chmod(stub, 0o755);
		queue = new WriterQueue();
		backend = new Backend({ binary: stub, root, queue });
		ial = await subject("IAL");
		other = await subject("OTH");
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
		await rm(tools, { recursive: true, force: true });
	});

	it("a study write is refused at once while an import of the same subject runs, other subjects are not blocked", async () => {
		const run = await runningImport(ial.folder);
		expect(queue.isHeld(ial.folder)).toBe(true);

		const error = await backend.rate(ial.ref, 7).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(BackendError);
		expect(error).toMatchObject({
			code: "conflict",
			command: "rate",
			message: "import of IAL is running; try again when it finishes",
		});
		expect(queue.waiters(ial.folder)).toBe(0);
		await expect(backend.setDone(ial.ref, true)).rejects.toMatchObject({ code: "conflict", command: "done" });
		await expect(backend.addSection(SEMESTER, "IAL", "More")).rejects.toMatchObject({ code: "conflict", command: "add-section" });

		await backend.rate(other.ref, 3);
		expect(await readFile(other.folder + "/OTH.toml", "utf8")).toContain("rating = 3");
		expect(await readFile(ial.manifest, "utf8")).not.toContain("rating = 7");

		run.cancel();
		await run.done;
		expect(queue.isHeld(ial.folder)).toBe(false);
		await backend.rate(ial.ref, 7);
		expect(await readFile(ial.manifest, "utf8")).toContain("rating = 7");
	});

	it("a study write is refused while an import of its subject is queued behind a study write", async () => {
		const held = queue.tryAcquire(ial.folder, "study");
		const waiting = backend.importSaved("page.html", ial.folder, () => {});
		expect(queue.waiters(ial.folder)).toBe(1);
		await expect(backend.rate(ial.ref, 4)).rejects.toMatchObject({ code: "conflict" });
		waiting.cancel();
		await expect(waiting.done).rejects.toMatchObject({ code: "cancelled" });
		held?.();
		expect(queue.isHeld(ial.folder)).toBe(false);
	});

	it("a study write is refused while an adopt --apply of its subject holds it", async () => {
		const held = queue.tryAcquire(ial.folder, "adopt");
		await expect(backend.rate(ial.ref, 4)).rejects.toMatchObject({
			code: "conflict",
			message: "adopt of IAL is running; try again when it finishes",
		});
		held?.();
	});

	it("study writes of one subject still run one after another", async () => {
		const edits = [backend.rate(ial.ref, 5), backend.setDone(ial.ref, true), backend.rate(ial.ref, 6)];
		await Promise.all(edits);
		const text = await readFile(ial.manifest, "utf8");
		expect(text).toContain("rating = 6");
		expect(text).toContain("done = true");
		expect(queue.isHeld(ial.folder)).toBe(false);
		await backend.setDone(ial.ref, false);
	});

	it("an import waits for a study write in progress and starts when it ends", async () => {
		const held = queue.tryAcquire(ial.folder, "study");
		expect(held).not.toBeNull();
		let started!: () => void;
		const firstEvent = new Promise<void>((resolveEvent) => { started = resolveEvent; });
		const run = backend.importSaved("page.html", ial.folder, () => started());
		expect(queue.waiters(ial.folder)).toBe(1);
		held?.();
		await firstEvent;
		run.cancel();
		await run.done;
		expect(queue.isHeld(ial.folder)).toBe(false);
	});

	it("cancel ends the wait of a queued import without spawning it", async () => {
		const held = queue.tryAcquire(ial.folder);
		const missing = new Backend({ binary: join(tools, "does-not-exist"), root, queue });
		const run = missing.importSaved("page.html", ial.folder, () => {});
		expect(queue.waiters(ial.folder)).toBe(1);
		run.cancel();
		// a spawn would have failed with code "spawn"
		await expect(run.done).rejects.toMatchObject({ code: "cancelled", command: "import-moodle" });
		expect(queue.waiters(ial.folder)).toBe(0);
		held?.();
		expect(queue.isHeld(ial.folder)).toBe(false);
	});

	it("adopt --apply of a semester-relative folder waits for a running import of that subject, and cancel ends the wait", async () => {
		const run = await runningImport(ial.folder);
		const folder = relative(root, ial.folder);
		expect(folder).not.toBe(ial.folder);
		const adopt = backend.adoptEvents({ semester: SEMESTER, folder, apply: true, baseSha256: null }, () => {});
		// Same key as the import's: had the adopt key drifted, it would not queue behind the import.
		expect(queue.waiters(ial.folder)).toBe(1);
		adopt.cancel();
		await expect(adopt.done).rejects.toMatchObject({ code: "cancelled", command: "adopt" });
		expect(queue.waiters(ial.folder)).toBe(0);
		run.cancel();
		await run.done;
		expect(queue.isHeld(ial.folder)).toBe(false);
	});

	it("a plan does not take the folder", async () => {
		await put(root, join(SEMESTER, "NEW-Thing", "a.md"), "# a\n");
		const held = queue.tryAcquire(join(root, SEMESTER, "NEW-Thing"));
		const plan = await backend.adoptPlan(SEMESTER, join(SEMESTER, "NEW-Thing"));
		expect(plan.mode).toBe("plan");
		held?.();
	});

	it("a failed study write reports a typed error and releases the subject", async () => {
		const error = await backend.rate({ ...ial.ref, item: "no-such-item" }, 5).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(BackendError);
		expect(error).toMatchObject({ code: "failed", command: "rate" });
		expect(queue.isHeld(ial.folder)).toBe(false);
	});

	it("a shared-materials sync holds only its own folder and passes the link on stdin, never as an argument", async () => {
		const link = "https://nextcloud.fit.vutbr.cz/s/SecretToken123";
		const seen = join(tools, "seen");
		const script = join(tools, "sync-stub.sh");
		await writeFile(script, `#!/bin/sh\nprintf '%s\\n' "$@" > '${seen}'\nread line\nprintf '%s\\n' "$line" > '${seen}.stdin'\nprintf '%s\\n' '{"v":1,"event":"phase","phase":"scan"}'\nread line\nprintf '%s\\n' '${ENVELOPE}'\n`);
		await chmod(script, 0o755);
		const on = new Backend({ binary: script, root, queue, allowTypes: ["doc"] });
		let started!: () => void;
		const scanning = new Promise<void>((resolveEvent) => { started = resolveEvent; });
		const run = on.nextcloudSync({ v: 1, share: link, skip: ["a"] }, SEMESTER, "IAL", () => started());
		await scanning;
		expect(queue.isHeld(join(ial.folder, "Nextcloud"))).toBe(true);
		await on.rate(ial.ref, 5);
		await expect(on.rate({ ...ial.ref, subject: "IAL/Nextcloud" }, 5)).rejects.toMatchObject({ code: "conflict" });
		run.cancel();
		await run.done;
		const args = await readFile(seen, "utf8");
		expect(args).toContain("nextcloud-sync\n--semester\n" + SEMESTER + "\n--subject\nIAL\n--allow-types\ndoc\n");
		expect(args).not.toContain("SecretToken123");
		expect(JSON.parse(await readFile(`${seen}.stdin`, "utf8"))).toEqual({ v: 1, share: link, skip: ["a"] });
		expect(await on.links(SEMESTER, "IAL/Nextcloud")).toEqual({ manifest: "", notes: [] });
	});

	describe("the key of an import is the key of its subject", () => {
		// A study write is refused only if the import holds the same key as subjectKey(), so refusal proves equality.
		it("holds for the destination the saved-page import builds", async () => {
			const destination = savedImportDestination(root, SEMESTER, relative(join(root, SEMESTER), ial.folder));
			if (!destination.ok) throw new Error(destination.message);
			const run = await runningImport(destination.destination);
			await expect(backend.rate(ial.ref, 2)).rejects.toMatchObject({ code: "conflict" });
			run.cancel();
			await run.done;
		});

		it("holds for the destination moodle-courses reports, however it is spelled", async () => {
			// importLive writes the session to stdin, which the blocking stub reads as its cancel line: it ends at once,
			// but the key is held synchronously from the call until the process settles.
			const session = { cookies: [] } as unknown as SessionPayload;
			for (const destination of [ial.folder, `${ial.folder}/`, join(ial.folder, "..", relative(join(root, SEMESTER), ial.folder))]) {
				const run = backend.importLive(session, "https://moodle.vut.cz/course/view.php?id=1", destination, "IAL", () => {});
				await expect(backend.rate(ial.ref, 2)).rejects.toMatchObject({ code: "conflict" });
				await run.done;
			}
			expect(queue.isHeld(ial.folder)).toBe(false);
		});
	});

	describe("listing while an import holds the subject", () => {
		it("does not rewrite a manifest with stale progress lines, and does once the import is over", async () => {
			const stale = await subject("STA");
			// A hand edit: done, but the manifest's progress line still says otherwise.
			await backend.rate(stale.ref, 5);
			const text = await readFile(stale.manifest, "utf8");
			expect(text.match(/done = false/g)).toHaveLength(1);
			await writeFile(stale.manifest, text.replace("done = false", "done = true"));
			const before = await readFile(stale.manifest);

			const run = await runningImport(stale.folder);
			const during = await backend.listItems(SEMESTER, "STA");
			expect(during.progress.bar).toContain("100%");
			await backend.listSections(SEMESTER, "STA");
			expect((await readFile(stale.manifest)).equals(before)).toBe(true);
			run.cancel();
			await run.done;

			await backend.listItems(SEMESTER, "STA");
			expect((await readFile(stale.manifest)).equals(before)).toBe(false);
		});
	});

	describe("the view refresh after a study write", () => {
		it("runs after the subject is released, and its failure does not fail the write", async () => {
			const seen: boolean[] = [];
			const refreshing = new Backend({
				binary: stub,
				root,
				queue,
				onStudyChanged: async () => {
					seen.push(queue.isHeld(other.folder));
					throw new Error("view exploded");
				},
			});
			const logged = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				const rated = await refreshing.rate(other.ref, 9);
				expect(rated.rating).toBe(9);
				expect(seen).toEqual([false]);
				expect(await readFile(other.folder + "/OTH.toml", "utf8")).toContain("rating = 9");
				expect(logged).toHaveBeenCalledTimes(1);
			} finally {
				logged.mockRestore();
			}
		});
	});
});
