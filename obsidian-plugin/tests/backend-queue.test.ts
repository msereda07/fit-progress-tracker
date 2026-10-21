// Study writes and imports of one subject are serialised by the Backend's writer queue. The import is a stub
// process that blocks until it is cancelled, so no test depends on timing: each step waits for an event.
import { chmod, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Backend, BackendError } from "../src/backend";
import { WriterQueue } from "../src/writer-queue";
import { put, SEMESTER } from "./support";

const ENVELOPE =
	'{"v":1,"ok":true,"command":"import-moodle","result":{"manifest":"m","root_note":null,"work_items":0,"mode":"offline","organisation":[]},"warnings":[]}';

describe("writer queue in the Backend", () => {
	let root: string;
	let tools: string;
	let stub: string;
	let queue: WriterQueue;
	let backend: Backend;
	let ial: { ref: { semester: string; subject: string; section: string; item: string }; folder: string; manifest: string };
	let other: { ref: { semester: string; subject: string; section: string; item: string }; folder: string };

	async function subject(code: string) {
		const created = await backend.createSubject(SEMESTER, code, code);
		const section = await backend.addSection(SEMESTER, code, "Week");
		const item = await backend.addItem(SEMESTER, code, section.id, "note", "Spec");
		return {
			ref: { semester: SEMESTER, subject: code, section: section.id, item: item.id },
			folder: dirname(created.manifest),
			manifest: created.manifest,
		};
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

	it("a study write waits for a running import of the same subject, other subjects are not blocked", async () => {
		let started!: () => void;
		const firstEvent = new Promise<void>((resolveEvent) => { started = resolveEvent; });
		const run = backend.importSaved("page.html", ial.folder, () => started());
		await firstEvent;
		expect(queue.isHeld(ial.folder)).toBe(true);

		const rated = backend.rate(ial.ref, 7);
		expect(queue.waiters(ial.folder)).toBe(1);

		await backend.rate(other.ref, 3);
		expect(await readFile(other.folder + "/OTH.toml", "utf8")).toContain("rating = 3");
		expect(await readFile(ial.manifest, "utf8")).not.toContain("rating = 7");

		run.cancel();
		await run.done;
		await rated;
		expect(await readFile(ial.manifest, "utf8")).toContain("rating = 7");
		expect(queue.isHeld(ial.folder)).toBe(false);
	});

	it("an import waits for a study write in progress and starts when it ends", async () => {
		const held = queue.tryAcquire(ial.folder);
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

	it("adopt --apply waits for the folder's import and can be cancelled while it waits", async () => {
		const held = queue.tryAcquire(resolve(root, ial.folder));
		const run = backend.adoptEvents({ semester: SEMESTER, folder: ial.folder, apply: true, baseSha256: null }, () => {});
		expect(queue.waiters(resolve(root, ial.folder))).toBe(1);
		run.cancel();
		await expect(run.done).rejects.toMatchObject({ code: "cancelled", command: "adopt" });
		held?.();
		expect(queue.isHeld(resolve(root, ial.folder))).toBe(false);
	});

	it("a failed study write reports a typed error and releases the subject", async () => {
		const error = await backend.rate({ ...ial.ref, item: "no-such-item" }, 5).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(BackendError);
		expect(error).toMatchObject({ code: "failed", command: "rate" });
		expect(queue.isHeld(ial.folder)).toBe(false);
	});

	it("a plan does not take the folder", async () => {
		await put(root, join(SEMESTER, "NEW-Thing", "a.md"), "# a\n");
		const held = queue.tryAcquire(resolve(root, SEMESTER, "NEW-Thing"));
		const plan = await backend.adoptPlan(SEMESTER, join(SEMESTER, "NEW-Thing"));
		expect(plan.mode).toBe("plan");
		held?.();
	});
});
