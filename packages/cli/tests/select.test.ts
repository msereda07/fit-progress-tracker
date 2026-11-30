import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { newSubject, publishNew } from "@fpt/core/src/storage/manifest";
import { ensureDir } from "@fpt/core/src/storage/workspace";
import { describe, expect, it } from "vitest";
import { chooseIndex, selectionDestination } from "../src/select";

function semester(): string {
	const root = fs.mkdtempSync(nodePath.join(os.tmpdir(), "fpt-select-"));
	const dir = nodePath.join(root, "2026-2027/winter");
	ensureDir(dir);
	return dir;
}

describe("selectionDestination", () => {
	it("should_keep_active_destination_and_reuse_existing_subject_with_czech_title", () => {
		const dir = semester();
		const path = selectionDestination(dir, "IFJ", "Formální jazyky a překladače (IFJ 26/27Z)");
		expect(nodePath.basename(path)).toBe("IFJ-Formalni-jazyky-a-prekladace");
		ensureDir(path);
		publishNew(nodePath.join(path, "IFJ.toml"), newSubject("IFJ", "My subject"));
		expect(selectionDestination(dir, "IFJ", "Renamed title")).toBe(path);
		const other = nodePath.join(dir, "IFJ-Other");
		ensureDir(other);
		publishNew(nodePath.join(other, "IFJ.toml"), newSubject("IFJ", "Other"));
		expect(() => selectionDestination(dir, "IFJ", "Any")).toThrow("duplicate subject code: IFJ");
	});
});

describe("chooseIndex", () => {
	const ask = (answers: (string | null)[]) => {
		const warned: string[] = [];
		const queue = [...answers];
		const result = chooseIndex("Choose", 3, async () => queue.shift() ?? null, (m) => warned.push(m));
		return { result, warned };
	};

	it("retries invalid input and returns a zero-based index", async () => {
		const { result, warned } = ask(["0", "x", "4", "2"]);
		expect(await result).toBe(1);
		expect(warned).toEqual(Array(3).fill("Choose a number from 1 to 3."));
	});

	it("gives up after 20 invalid tries and cancels on EOF", async () => {
		await expect(ask(Array(20).fill("nope")).result).rejects.toThrow("too many invalid selections");
		await expect(ask([]).result).rejects.toThrow("selection cancelled");
	});
});
