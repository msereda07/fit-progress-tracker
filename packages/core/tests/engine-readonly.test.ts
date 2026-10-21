// listItems / listSections write the manifest when its derived progress lines are stale (like the Rust CLI).
// `persist: false` computes the same answer without writing, for a caller whose import holds the subject.
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine";
import { makeRoot, SEM } from "./helpers";

async function staleSubject(): Promise<{ engine: Engine; manifest: string }> {
	const engine = new Engine({ root: makeRoot() });
	const { manifest } = await engine.createSubject(SEM, "TST", "Test");
	const { id: section } = await engine.addSection(SEM, "TST", "Week");
	const { id } = await engine.addItem(SEM, "TST", section, "task", "Do it");
	await engine.rate({ semester: SEM, subject: "TST", section, item: id }, 5);
	// A hand edit: the item is done, but the `progress` line of the manifest still says 0%.
	const text = readFileSync(manifest, "utf8");
	expect(text.match(/done = false/g)).toHaveLength(1);
	writeFileSync(manifest, text.replace("done = false", "done = true"));
	return { engine, manifest };
}

describe("listing without persisting", () => {
	it("listItems(persist: false) leaves a stale manifest untouched and reports the same data as the writing call", async () => {
		const { engine, manifest } = await staleSubject();
		const stale = readFileSync(manifest);

		const readOnly = await engine.listItems(SEM, "TST", { persist: false });
		expect(readFileSync(manifest).equals(stale)).toBe(true);
		expect(readOnly.progress.bar).toContain("100%");

		const writing = await engine.listItems(SEM, "TST");
		expect(readFileSync(manifest).equals(stale)).toBe(false);
		expect(readFileSync(manifest, "utf8")).toContain('progress = "[##########] 100%"');
		expect(writing).toEqual(readOnly);
	});

	it("listSections(persist: false) leaves a stale manifest untouched and reports the same data as the writing call", async () => {
		const { engine, manifest } = await staleSubject();
		const stale = readFileSync(manifest);

		const readOnly = await engine.listSections(SEM, "TST", { persist: false });
		expect(readFileSync(manifest).equals(stale)).toBe(true);

		const writing = await engine.listSections(SEM, "TST");
		expect(readFileSync(manifest).equals(stale)).toBe(false);
		expect(writing).toEqual(readOnly);
	});
});
