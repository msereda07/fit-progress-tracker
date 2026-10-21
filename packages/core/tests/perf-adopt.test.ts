// adopt must stay linear in the number of files and must not hold the event loop for long: the Obsidian plugin
// runs it in-process, so a long synchronous stretch freezes the UI. The checks are an operation count (exact,
// not timing) and the longest gap of a setImmediate heartbeat with generous headroom.
import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { Engine } from "../src/engine";
import { addItem, addSection, ItemIndex } from "../src/storage/edit";
import { newSubject } from "../src/storage/manifest";
import { Table } from "../src/toml/document";
import { makeRoot, put, SEM } from "./helpers";

const SECTIONS = 10;

/** `files` small files spread over ten top-level folders, with a few repeated stems so title conflicts occur. */
function populate(root: string, folder: string, files: number): void {
	for (let i = 0; i < files; i++) put(root, `${SEM}/${folder}/s${i % SECTIONS}/f${i}.md`, `# ${i}\n`);
	put(root, `${SEM}/${folder}/s0/a/same.txt`, "a");
	put(root, `${SEM}/${folder}/s0/b/same.txt`, "b");
}

async function heartbeat<T>(run: () => Promise<T>): Promise<{ value: T; maxGap: number }> {
	let maxGap = 0;
	let last = performance.now();
	let stop = false;
	const beat = (async () => {
		while (!stop) {
			await setImmediate();
			const now = performance.now();
			maxGap = Math.max(maxGap, now - last);
			last = now;
		}
	})();
	try {
		const value = await run();
		return { value, maxGap: Math.max(maxGap, performance.now() - last) };
	} finally {
		stop = true;
		await beat;
	}
}

describe("adopt scaling", () => {
	it("does work proportional to the number of files (doubling the files does not quadruple the manifest reads)", async () => {
		const reads = async (files: number): Promise<number> => {
			const root = makeRoot();
			populate(root, "IAL-Big", files);
			const spy = vi.spyOn(Table.prototype, "value");
			try {
				const plan = await new Engine({ root }).adoptPlan(SEM, `${SEM}/IAL-Big`);
				expect(plan.items).toHaveLength(files + 2);
				return spy.mock.calls.length;
			} finally {
				spy.mockRestore();
			}
		};
		const small = await reads(300);
		const large = await reads(600);
		expect(large / small).toBeLessThan(2.5);
	});

	it("plans and applies 3000 files without freezing the event loop", async () => {
		const root = makeRoot();
		populate(root, "IAL-Big", 3000);
		const folder = `${SEM}/IAL-Big`;
		const engine = new Engine({ root });
		const started = performance.now();
		const planned = await heartbeat(() => engine.adoptPlan(SEM, folder));
		expect(planned.value.items).toHaveLength(3002);
		const applied = await heartbeat(() => engine.adoptApply({ semester: SEM, folder, baseSha256: planned.value.base_sha256 }));
		expect(applied.value.added).toEqual({ sections: SECTIONS, items: 3002 });
		expect(performance.now() - started).toBeLessThan(25_000);
		expect(planned.maxGap).toBeLessThan(250);
		expect(applied.maxGap).toBeLessThan(250);
	}, 30_000);
});

describe("addItem with an index", () => {
	function subject() {
		const doc = newSubject("TST", "Test");
		addSection(doc, "Week");
		return doc;
	}

	it("allocates the same ids as a rescan: the smallest free manual-N, filling gaps", () => {
		const first = subject();
		const second = subject();
		for (const doc of [first, second]) {
			for (const id of ["manual-1", "manual-3", "manual-4"]) {
				doc.pushTable(doc.root, "items", [["id", id], ["section", "week"], ["kind", "task"], ["title", id], ["done", false]]);
			}
		}
		const index = new ItemIndex(first);
		const batch = ["a", "b", "c", "d"].map((title) => addItem(first, "week", "task", title, undefined, index));
		const single = ["a", "b", "c", "d"].map((title) => addItem(second, "week", "task", title));
		expect(batch).toEqual(["manual-2", "manual-5", "manual-6", "manual-7"]);
		expect(single).toEqual(batch);
		expect(first.toString()).toBe(second.toString());
	});

	it("keeps the errors of a rescan: unknown section, duplicate title per section, tracked path", () => {
		const doc = subject();
		addSection(doc, "Other");
		const index = new ItemIndex(doc);
		addItem(doc, "week", "note", "Spec", "spec.md", index);
		expect(() => addItem(doc, "nope", "note", "X", undefined, index)).toThrow("unknown section: nope");
		expect(() => addItem(doc, "week", "note", "Spec", undefined, index)).toThrow("item title already exists in section week: Spec");
		expect(() => addItem(doc, "week", "note", "Other title", "spec.md", index)).toThrow("path already tracked: spec.md");
		expect(addItem(doc, "other", "note", "Spec", undefined, index)).toBe("manual-2");
	});

	it("sees sections added after the index was built", () => {
		const doc = subject();
		const index = new ItemIndex(doc);
		const id = addSection(doc, "Late");
		expect(addItem(doc, id, "task", "T", undefined, index)).toBe("manual-1");
	});
});
