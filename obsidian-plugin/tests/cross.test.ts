// Rust CLI import -> in-process study edits through core -> Rust CLI re-import. The two implementations share
// the manifest on disk, so the edits must survive the re-import without a conflict or any other change, and
// the CLI's own list-items must read back exactly what core wrote.
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toJson } from "../../packages/core/src/engine";
import { Backend } from "../src/backend";
import type { ImportEvent, ListItemsResult } from "../src/contract";
import { saveCollection, SEMESTER } from "./support";

const BIN = process.env.FPT_BIN ?? resolve("../target/debug/fit-progress-tracker");

describe("Rust import, core study edits, Rust re-import", () => {
	let root: string;
	let input: string;
	let backend: Backend;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "fit-tracker-cross-"));
		input = await mkdtemp(join(tmpdir(), "fit-tracker-cross-input-"));
		backend = new Backend({ binary: BIN, root, timeoutMs: 60_000 });
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
		await rm(input, { recursive: true, force: true });
	});

	/** What the CLI prints for list-items, as plain JSON (core keeps big integers as bigint). */
	const viaCore = async (): Promise<ListItemsResult> => JSON.parse(toJson(await backend.listItems(SEMESTER, "IAL")));
	const viaRust = (): Promise<ListItemsResult> => backend.run<ListItemsResult>("list-items", ["--semester", SEMESTER, "--subject", "IAL"]);
	const importPage = async (html: string) => {
		const events: ImportEvent[] = [];
		const { result } = await backend.importSaved(html, join(root, SEMESTER, "IAL"), (e) => events.push(e), { code: "IAL" }).done;
		return { result, events };
	};

	it("keeps ratings, completion and subtasks through a re-import, and both sides read the same items", async () => {
		const html = await saveCollection(input);
		const first = await importPage(html);
		expect(first.result.mode).toBe("offline");

		const imported = await viaCore();
		expect(await viaRust()).toEqual(imported);
		const roots = imported.items.filter((item) => item.address !== null);
		expect(roots.length).toBeGreaterThanOrEqual(2);
		const [rated, parent] = roots;
		const refOf = (item: typeof rated, address = item.address as string) => ({ semester: SEMESTER, subject: "IAL", section: item.section, item: address });

		await backend.rate(refOf(rated), 7);
		await backend.setDone(refOf(rated), true);
		await backend.addSubtask(refOf(parent) as ReturnType<typeof refOf> & { section: string }, "Self-check", 3);
		await backend.setDone(refOf(parent, `${parent.address}/Self-check`), true);

		const edited = await viaCore();
		expect(edited.items.find((item) => item.address === rated.address)).toMatchObject({ rating: 7, done: true, state: "done" });
		expect(edited.items.find((item) => item.address === parent.address)?.subtasks).toMatchObject([{ title: "Self-check", rating: 3, done: true }]);
		expect(await viaRust()).toEqual(edited);

		const manifest = join(root, SEMESTER, "IAL", "IAL.toml");
		const before = await readFile(manifest, "utf8");
		// An edit attempted while the import runs is refused up front; it must not reach the manifest the import holds.
		const running = backend.importSaved(html, join(root, SEMESTER, "IAL"), () => {}, { code: "IAL" });
		await expect(backend.rate(refOf(rated), 9)).rejects.toMatchObject({ code: "conflict", command: "rate" });
		await expect(backend.listItems(SEMESTER, "IAL")).resolves.toBeDefined();
		const again = (await running.done).result;
		expect(again.manifest).toBe(first.result.manifest);

		// No conflict above, and no false change: nothing the user did was touched.
		expect(await readFile(manifest, "utf8")).toBe(before);
		expect(await viaCore()).toEqual(edited);
		expect(await viaRust()).toEqual(edited);

		// Once the import is over the same edit goes through.
		await backend.rate(refOf(rated), 7);
		expect(await readFile(manifest, "utf8")).toBe(before);
	}, 120_000);
});
