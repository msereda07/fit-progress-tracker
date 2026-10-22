// Port of tests/section_hub.rs: generated section hub notes of a saved import.
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { collection, fixture, FixtureDir, readText, snapshot } from "../../harness/src/index";
import { importSaved } from "../src/import/saved";
import { load } from "../src/storage/manifest";
import type { Table } from "../src/toml/document";

const HUB = "Přednášky/Přednášky.md";

function percentDecode(s: string): string {
	const out: number[] = [];
	const bytes = Buffer.from(s, "utf8");
	for (let i = 0; i < bytes.length; i++) {
		const b = bytes[i] as number;
		if (b === 0x25) {
			out.push(Number.parseInt(String.fromCharCode(bytes[i + 1] as number, bytes[i + 2] as number), 16));
			i += 2;
		} else out.push(b);
	}
	return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(out));
}
/** Relative Markdown link targets of `note` (a subject-relative path). */
function targets(root: string, note: string): string[] {
	return readText(path.join(root, note))
		.split("](")
		.slice(1)
		.map((after) => after.split(")")[0] as string)
		.filter((t) => !t.startsWith("http") && !t.startsWith("#"))
		.map((t) => percentDecode(t.split("#")[0] as string));
}
function resolve(root: string, note: string, target: string): string {
	const parts = path.join(root, note).split("/");
	parts.pop();
	for (const part of target.split("/")) {
		if (part === "..") parts.pop();
		else parts.push(part);
	}
	return parts.join("/");
}
async function imported(): Promise<[FixtureDir, FixtureDir]> {
	const input = collection();
	const out = new FixtureDir();
	await importSaved(input.join("course.html"), out.path, null);
	return [input, out];
}
function itemIds(root: string): string[] {
	const { doc } = load(path.join(root, "IAL.toml"));
	return (doc.root.aot("items") as Table[]).map((t) => t.str("id") as string);
}
const isFile = (p: string): boolean => fs.existsSync(p) && fs.statSync(p).isFile();

describe("section_hub", () => {
	it("hub_should_link_course_note_items_and_attachments_in_source_order", async () => {
		const [, out] = await imported();
		const text = readText(out.join(HUB));
		expect(text.startsWith("# Přednášky\n"), text).toBe(true);
		expect(text).toContain("## Linked materials");
		expect(text.endsWith("\n## Moje poznámky\n"), text).toBe(true);
		const links = targets(out.path, HUB);
		expect(links[0], text).toBe("../IAL.md");
		for (const link of links) expect(isFile(resolve(out.path, HUB, link)), `${link} in\n${text}`).toBe(true);
		const position = (needle: string): number => {
			const at = links.findIndex((l) => l.endsWith(needle));
			if (at < 0) throw new Error(`${needle} not linked in\n${text}`);
			return at;
		};
		const note = position("Prezentace k přednáškám/index.md");
		const pdfs = ["01_2026_Uvod_a_slozitost.pdf", "02_2026_ADT_seznamy.pdf", "03_2026_Zasobnik_fronta.pdf"].map(position) as [number, number, number];
		expect(note < pdfs[0] && pdfs[0] < pdfs[1] && pdfs[1] < pdfs[2]).toBe(true);
		const root = readText(out.join("IAL.md"));
		expect(root).toContain("](P%C5%99edn%C3%A1%C5%A1ky/P%C5%99edn%C3%A1%C5%A1ky.md)");
		expect(targets(out.path, "IAL.md").some((l) => l === "Přednášky/Přednášky.md")).toBe(true);
		for (const hub of ["Domácí úlohy/Domácí úlohy.md", "Úvod/Úvod.md"]) expect(isFile(out.join(hub)), hub).toBe(true);
	});

	it("hubs_should_not_add_progress_items", async () => {
		const [, out] = await imported();
		const { doc } = load(out.join("IAL.toml"));
		const items = doc.root.aot("items") as Table[];
		expect(items.length).toBe(4);
		expect(items.every((t) => !(t.str("path")?.endsWith("/Přednášky.md") ?? false))).toBe(true);
		const hub = (doc.root.aot("artifacts") as Table[]).find((a) => a.str("path") === HUB) as Table;
		expect(hub).toBeDefined();
		expect(hub.has("work_item_id")).toBe(false);
		expect(hub.str("status")).toBe("generated");
	});

	it("unchanged_reimport_should_write_nothing", async () => {
		const [input, out] = await imported();
		const before = snapshot(out.path);
		await importSaved(input.join("course.html"), out.path, null);
		expect(snapshot(out.path)).toEqual(before);
	});

	it("edited_hub_should_be_kept_and_reviewed_when_generated_content_changes", async () => {
		const [input, out] = await imported();
		const ids = itemIds(out.path);
		const hub = out.join(HUB);
		const edited = `${readText(hub)}\nMoje vlastní poznámka.\n`;
		fs.writeFileSync(hub, edited);
		const before = snapshot(out.path);
		await importSaved(input.join("course.html"), out.path, null);
		expect(snapshot(out.path), "unchanged source must not touch the hub").toEqual(before);

		input.write("course.html", fixture("moodle/ial-course.html").replaceAll("Prezentace k přednáškám", "Prezentace přednášek"));
		await importSaved(input.join("course.html"), out.path, null);
		expect(readText(hub)).toBe(edited);
		const { doc } = load(out.join("IAL.toml"));
		const artifact = (doc.root.aot("artifacts") as Table[]).find((a) => a.str("owner_source_id")?.endsWith(":cm:hub-141188")) as Table;
		const review = artifact.aot("reviews")?.[0] as Table;
		expect(review.str("kind")).toBe("conflict");
		expect(review.str("state")).toBe("pending");
		expect(readText(out.join(review.str("incoming_path") as string))).toContain("Prezentace přednášek");
		expect(itemIds(out.path)).toEqual(ids);
	});
});
