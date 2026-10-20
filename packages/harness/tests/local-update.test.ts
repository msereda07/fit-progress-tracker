import * as fs from "node:fs";
import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import { collection, envelope, fixture, FixtureDir, readText, runCli, strictUtf8 } from "../src/index";

const SEM = "2026-2027/winter";

function json(root: FixtureDir, args: readonly string[]): any {
	const output = runCli(["--root", root.path, "--json", ...args]);
	const value = envelope(output);
	expect(output.status, JSON.stringify(value)).toBe(0);
	return value;
}

function importSaved(root: FixtureDir, input: FixtureDir, destination: string): void {
	json(root, ["import-moodle", "--html", input.join("course.html"), "--destination", destination]);
}

/** Reads the value from both JSON surfaces and asserts they agree. */
function lastUpdate(root: FixtureDir): any {
	const listed = json(root, ["list-subjects", "--semester", SEM]).result.subjects[0].last_local_update;
	const items = json(root, ["list-items", "--semester", SEM, "--subject", "IAL"]).result.subject.last_local_update;
	expect(listed).toEqual(items);
	return listed;
}

function isUtcStamp(s: string): boolean {
	return /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(s);
}

/** `doc["sync"]["last_local_update"]`: the whole manifest must parse as TOML (Rust `DocumentMut`). */
function syncLastLocalUpdate(manifest: string): unknown {
	const doc: any = parse(manifest, { integersAsBigInt: true });
	return doc.sync.last_local_update;
}

describe("local_update", () => {
	it("import_records_last_local_update_only_when_material_changes", () => {
		const input = collection();
		const root = new FixtureDir();
		const destination = root.join("2026-2027/winter/IAL-Algoritmy");
		const manifest = `${destination}/IAL.toml`;

		importSaved(root, input, destination);
		const firstValue = lastUpdate(root);
		expect(typeof firstValue, "set by first import").toBe("string");
		const first: string = firstValue;
		expect(isUtcStamp(first), first).toBe(true);
		expect(syncLastLocalUpdate(readText(manifest))).toBe(first);

		// Study commands never move the timestamp.
		const item = json(root, ["list-items", "--semester", SEM, "--subject", "IAL"]).result.items[0];
		json(root, [
			"rate",
			"--semester",
			SEM,
			"--subject",
			"IAL",
			"--section",
			item.section,
			"--item",
			item.number,
			"--rating",
			"4",
		]);
		expect(lastUpdate(root)).toBe(first);

		// An unchanged re-import publishes nothing new and leaves the manifest bytes alone.
		const before = fs.readFileSync(manifest);
		importSaved(root, input, destination);
		expect(fs.readFileSync(manifest).equals(before)).toBe(true);
		expect(lastUpdate(root)).toBe(first);

		// Backdate the stamp so a rewrite is observable within the same second.
		const backdated = strictUtf8(before).replaceAll(first, "2000-01-01T00:00:00Z");
		fs.writeFileSync(manifest, backdated);
		input.write(
			"Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
			fixture("moodle/ial-assignment.html").replaceAll("nezasahujte", "neměňte"),
		);
		importSaved(root, input, destination);
		const updated = lastUpdate(root);
		expect(typeof updated, "set by changed import").toBe("string");
		expect(isUtcStamp(updated), updated).toBe(true);
		expect(updated >= first, `${updated} < ${first}`).toBe(true);
	});
});
