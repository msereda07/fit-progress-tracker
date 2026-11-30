// Port of tests/manifest_roundtrip.rs: one `it` per Rust #[test], same names, same assertions.
// Each test is a near twin of a case in manifest-roundtrip.test.ts (salvaged from the earlier
// attempt); the pairing is listed in the Phase 1 report. These versions keep the Rust assertions
// byte-exact (including `bytes == original` checks and the exact completion_state strings).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rateTarget, toggleTarget } from "../src/storage/edit";
import { entries, load, replaceChecked } from "../src/storage/manifest";
import { completionState, refreshProgress } from "../src/storage/progress";
import { makeRoot } from "./helpers";

const TEXT =
	"# student\ncode = 'IZP'\ntitle = 'Intro'\n[[sections]]\ntitle = 'Week'\nid = 'week'\n[[items]]\ntitle = 'Study'\nid = 'manual-1'\nextra = 'preserve' # hand note\nrating = 0 # my weight\ndone = false\n[[items]]\nid = 'manual-2'\ntitle = 'Other'\nrating = 11\ndone = false\n[future]\nnotes = 'leave alone'\n";

function fixture(text: string): string {
	const path = join(makeRoot(), "IZP.toml");
	writeFileSync(path, text);
	return path;
}

const readText = (path: string): string => readFileSync(path, "utf8");

describe("manifest_roundtrip.rs", () => {
	it("rating_edit_preserves_comments_and_other_weights", () => {
		const path = fixture(TEXT);
		const { doc, bytes } = load(path);
		rateTarget(doc, undefined, "manual-1", 10);
		replaceChecked(path, bytes, doc);
		expect(readText(path)).toBe(TEXT.replace("rating = 0 # my weight", "rating = 10 # my weight"));
	});

	it("rating_invalid_disk_and_conflicting_snapshot_do_not_replace_bytes", () => {
		const path = fixture(TEXT.replace("rating = 11", "rating = -1"));
		const invalid = readFileSync(path);
		expect(() => load(path)).toThrow();
		expect(readFileSync(path).equals(invalid)).toBe(true);

		writeFileSync(path, TEXT);
		const { doc, bytes } = load(path);
		rateTarget(doc, undefined, "manual-1", 3);
		const edited = TEXT.replace("extra = 'preserve'", "extra = 'new edit'");
		writeFileSync(path, edited);
		expect(() => replaceChecked(path, bytes, doc)).toThrow();
		expect(readText(path)).toBe(edited);
	});

	it("completion_checked_write_preserves_inline_comment_and_conflicting_editor_bytes", () => {
		const original = TEXT.replace("done = false", "done = false # hand edit");
		const path = fixture(original);
		const first = load(path);
		toggleTarget(first.doc, undefined, "manual-1");
		const external = original.replace("extra = 'preserve'", "extra = 'editor'");
		writeFileSync(path, external);
		expect(() => replaceChecked(path, first.bytes, first.doc)).toThrow();
		expect(readText(path)).toBe(external);
		const second = load(path);
		toggleTarget(second.doc, undefined, "manual-1");
		replaceChecked(path, second.bytes, second.doc);
		expect(readText(path)).toBe(external.replace("done = false # hand edit", "done = true # hand edit"));
	});

	it("completion_write_failure_does_not_change_original", () => {
		const path = fixture(TEXT);
		const { doc, bytes } = load(path);
		toggleTarget(doc, undefined, "manual-1");
		const missing = join(path, "..", "nonexistent-manifest-parent", "IZP.toml");
		expect(() => replaceChecked(missing, bytes, doc)).toThrow();
		expect(readText(path)).toBe(TEXT);
	});

	it("subtasks_nested_tables_attach_to_correct_root_and_retain_order_and_comments", () => {
		const text =
			"# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\nsection = 'week'\ntitle = 'Project'\ndone = false # keep\n[[items.subtasks]]\ntitle = 'Read'\nrating = 0 # zero\ndone = false\n[[items.subtasks.subtasks]]\ntitle = 'Chapter'\ndone = false\n[[items.subtasks]]\ntitle = 'Write'\ndone = false\n[[items]]\nid = 'two'\nsection = 'week'\ntitle = 'Other'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\ndone = false\n";
		const path = fixture(text);
		const { doc, bytes } = load(path);
		const roots = entries(doc, "items");
		const children = roots[0]?.aot("subtasks");
		expect(children?.[0]?.str("title")).toBe("Read");
		expect(children?.[1]?.str("title")).toBe("Write");
		expect(roots[1]?.aot("subtasks")?.[0]?.str("title")).toBe("Read");
		expect(bytes.equals(Buffer.from(text))).toBe(true);
		expect(doc.toString()).toBe(text);
	});

	it("subtasks_reject_duplicate_roots_and_nested_siblings_without_rewriting", () => {
		const base =
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\nsection = 'week'\ntitle = 'Same'\ndone = false\n[[items]]\nid = 'two'\nsection = 'week'\ntitle = 'Other'\ndone = false\n";
		for (const text of [
			base.replace("title = 'Other'", "title = 'Same'"),
			`${base}[[items.subtasks]]\ntitle = 'Read'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\ndone = false\n`,
			`${base}[[items.subtasks]]\ntitle = 'Read'\nrating = -1\ndone = false\n`,
			`${base}[[items.subtasks]]\ntitle = 'Read'\ndone = 'no'\n`,
			`${base}[[items.subtasks]]\ntitle = 'Read'\ndone = false\ndone_override = 'yes'\n`,
			`${base}subtasks = 'not an array of tables'\n`,
		]) {
			const path = fixture(text);
			expect(() => load(path), `should reject ${text}`).toThrow();
			expect(readFileSync(path).equals(Buffer.from(text))).toBe(true);
		}
	});

	it("subtasks_legacy_done_parent_reopens_without_erasing_child_or_comments", () => {
		const text =
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\ntitle = 'Project'\ndone = true # parent\ndone_override = true # manual\n[[items.subtasks]]\ntitle = 'Read'\ndone = false # child\n";
		const path = fixture(text);
		const { doc, bytes } = load(path);
		expect(toggleTarget(doc, undefined, "project")).toBe(false);
		replaceChecked(path, bytes, doc);
		const saved = readText(path);
		expect(saved.includes("done = false # parent")).toBe(true);
		expect(saved.includes("done_override = false # manual")).toBe(true);
		expect(saved.includes("done = false # child")).toBe(true);
		expect(entries(load(path).doc, "items")[0]?.bool("done")).toBe(false);
	});

	it("subtasks_legacy_parent_done_alone_counts_for_ancestors_then_rederives", () => {
		const text =
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\ntitle = 'Project'\ndone = false\n[[items.subtasks]]\ntitle = 'Research'\ndone = true # legacy manual override\n[[items.subtasks.subtasks]]\ntitle = 'Read'\ndone = false # untouched\n";
		const path = fixture(text);
		const { doc, bytes } = load(path);
		const parent = entries(doc, "items")[0];
		if (parent === undefined) throw new Error("missing item");
		expect(completionState(parent)).toBe("done");
		expect(toggleTarget(doc, "week", "Project/Research")).toBe(false);
		replaceChecked(path, bytes, doc);
		const saved = readText(path);
		expect(saved.includes("done = false # legacy manual override") && saved.includes("done = false # untouched")).toBe(true);
		const reloaded = entries(load(path).doc, "items")[0];
		if (reloaded === undefined) throw new Error("missing item");
		expect(completionState(reloaded)).toBe("not done");
	});

	it("progress_two_maximum_ratings_publish_checked_and_keep_hand_edits", () => {
		const text =
			"# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\ntitle = 'Project'\nrating = 7 # inactive\ndone = false\n[[items.subtasks]]\ntitle = 'First'\nrating = 9223372036854775807 # keep\ndone = true\n[[items.subtasks]]\ntitle = 'Second'\nrating = 9223372036854775807\ndone = false\n";
		const path = fixture(text);
		const { doc, bytes } = load(path);
		const stats = refreshProgress(doc);
		expect(stats.toString()).toBe("[#####     ] 50% rated 9223372036854775807/18446744073709551614; unrated 0");
		replaceChecked(path, bytes, doc);
		const saved = readText(path);
		expect(saved.startsWith('# student\ncode = \'IZP\'\ntitle = \'Intro\'\nprogress = "[#####     ] 50%"\nunrated = 0\n'), saved).toBe(true);
		expect(
			saved.includes("rating = 9223372036854775807 # keep\ndone = true") && saved.includes("rating = 7 # inactive"),
		).toBe(true);
		expect(saved.includes('progress = "[#####     ] 50%"')).toBe(true);
		expect(refreshProgress(doc).toString()).toBe(stats.toString());
		expect(readText(path)).toBe(doc.toString());
	});

	it("progress_rejects_unsafe_nested_path_before_refreshing_stale_bars", () => {
		const text =
			"code = 'IZP'\ntitle = 'Intro'\nprogress = 'old' # keep\n[[items]]\nid = 'one'\ntitle = 'Project'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\nrating = 0\ndone = true\npath = '../outside.md'\n";
		const path = fixture(text);
		expect(() => load(path)).toThrow();
		expect(readFileSync(path).equals(Buffer.from(text))).toBe(true);
	});
});
