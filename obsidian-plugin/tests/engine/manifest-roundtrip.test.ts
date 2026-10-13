import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rateTarget, toggleTarget } from "../../src/engine/storage/edit";
import { entries, load, replaceChecked } from "../../src/engine/storage/manifest";
import { completionState, refreshProgress } from "../../src/engine/storage/progress";
import { makeRoot } from "./helpers";

const TEXT =
	"# student\ncode = 'IZP'\ntitle = 'Intro'\n[[sections]]\ntitle = 'Week'\nid = 'week'\n[[items]]\ntitle = 'Study'\nid = 'manual-1'\nextra = 'preserve' # hand note\nrating = 0 # my weight\ndone = false\n[[items]]\nid = 'manual-2'\ntitle = 'Other'\nrating = 11\ndone = false\n[future]\nnotes = 'leave alone'\n";

function fixture(text: string): string {
	const path = join(makeRoot(), "IZP.toml");
	writeFileSync(path, text);
	return path;
}

const text = (path: string): string => readFileSync(path, "utf8");

describe("manifest round trip", () => {
	it("keeps comments and other weights when one rating changes", () => {
		const path = fixture(TEXT);
		const { doc, bytes } = load(path);
		rateTarget(doc, undefined, "manual-1", 10);
		replaceChecked(path, bytes, doc);
		expect(text(path)).toBe(TEXT.replace("rating = 0 # my weight", "rating = 10 # my weight"));
	});

	it("rejects invalid disk state and conflicting snapshots without replacing bytes", () => {
		const invalid = TEXT.replace("rating = 11", "rating = -1");
		const path = fixture(invalid);
		expect(() => load(path)).toThrow();
		expect(text(path)).toBe(invalid);

		writeFileSync(path, TEXT);
		const { doc, bytes } = load(path);
		rateTarget(doc, undefined, "manual-1", 3);
		const edited = TEXT.replace("extra = 'preserve'", "extra = 'new edit'");
		writeFileSync(path, edited);
		expect(() => replaceChecked(path, bytes, doc)).toThrow("changed since read; retry");
		expect(text(path)).toBe(edited);
	});

	it("flips completion in place, and refuses a stale snapshot until reloaded", () => {
		const original = TEXT.replace("done = false", "done = false # hand edit");
		const path = fixture(original);
		const first = load(path);
		toggleTarget(first.doc, undefined, "manual-1");
		const external = original.replace("extra = 'preserve'", "extra = 'editor'");
		writeFileSync(path, external);
		expect(() => replaceChecked(path, first.bytes, first.doc)).toThrow("changed since read");
		expect(text(path)).toBe(external);
		const second = load(path);
		toggleTarget(second.doc, undefined, "manual-1");
		replaceChecked(path, second.bytes, second.doc);
		expect(text(path)).toBe(external.replace("done = false # hand edit", "done = true # hand edit"));
	});

	it("leaves the original untouched when the target cannot be written", () => {
		const path = fixture(TEXT);
		const { doc, bytes } = load(path);
		toggleTarget(doc, undefined, "manual-1");
		expect(() => replaceChecked(join(path, "..", "missing-parent", "IZP.toml"), bytes, doc)).toThrow();
		expect(text(path)).toBe(TEXT);
	});

	it("attaches nested tables to the right root and re-serializes byte for byte", () => {
		const nested =
			"# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\nsection = 'week'\ntitle = 'Project'\ndone = false # keep\n[[items.subtasks]]\ntitle = 'Read'\nrating = 0 # zero\ndone = false\n[[items.subtasks.subtasks]]\ntitle = 'Chapter'\ndone = false\n[[items.subtasks]]\ntitle = 'Write'\ndone = false\n[[items]]\nid = 'two'\nsection = 'week'\ntitle = 'Other'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\ndone = false\n";
		const { doc, bytes } = load(fixture(nested));
		const [one, two] = entries(doc, "items");
		expect(one?.aot("subtasks")?.map((t) => t.str("title"))).toEqual(["Read", "Write"]);
		expect(two?.aot("subtasks")?.map((t) => t.str("title"))).toEqual(["Read"]);
		expect(bytes.toString()).toBe(nested);
		expect(doc.toString()).toBe(nested);
	});

	it.each([
		["duplicate root titles", (base: string) => base.replace("title = 'Other'", "title = 'Same'")],
		["duplicate sibling subtasks", (base: string) => `${base}[[items.subtasks]]\ntitle = 'Read'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\ndone = false\n`],
		["negative subtask rating", (base: string) => `${base}[[items.subtasks]]\ntitle = 'Read'\nrating = -1\ndone = false\n`],
		["non-boolean subtask done", (base: string) => `${base}[[items.subtasks]]\ntitle = 'Read'\ndone = 'no'\n`],
		["non-boolean done_override", (base: string) => `${base}[[items.subtasks]]\ntitle = 'Read'\ndone = false\ndone_override = 'yes'\n`],
		["subtasks that are not tables", (base: string) => `${base}subtasks = 'not an array of tables'\n`],
	])("rejects %s without rewriting the file", (_name, mutate) => {
		const base =
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\nsection = 'week'\ntitle = 'Same'\ndone = false\n[[items]]\nid = 'two'\nsection = 'week'\ntitle = 'Other'\ndone = false\n";
		const mutated = mutate(base);
		const path = fixture(mutated);
		expect(() => load(path)).toThrow();
		expect(text(path)).toBe(mutated);
	});

	it("reopens a legacy done parent without erasing the child or comments", () => {
		const legacy =
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\ntitle = 'Project'\ndone = true # parent\ndone_override = true # manual\n[[items.subtasks]]\ntitle = 'Read'\ndone = false # child\n";
		const path = fixture(legacy);
		const { doc, bytes } = load(path);
		expect(toggleTarget(doc, undefined, "project")).toBe(false);
		replaceChecked(path, bytes, doc);
		const saved = text(path);
		expect(saved).toContain("done = false # parent");
		expect(saved).toContain("done_override = false # manual");
		expect(saved).toContain("done = false # child");
		expect(entries(load(path).doc, "items")[0]?.bool("done")).toBe(false);
	});

	it("counts a legacy done subtask for its ancestors, then re-derives after reopening", () => {
		const legacy =
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\ntitle = 'Project'\ndone = false\n[[items.subtasks]]\ntitle = 'Research'\ndone = true # legacy manual override\n[[items.subtasks.subtasks]]\ntitle = 'Read'\ndone = false # untouched\n";
		const path = fixture(legacy);
		const { doc, bytes } = load(path);
		expect(completionState(entries(doc, "items")[0] ?? doc.root)).toBe("done");
		expect(toggleTarget(doc, "week", "Project/Research")).toBe(false);
		replaceChecked(path, bytes, doc);
		const saved = text(path);
		expect(saved).toContain("done = false # legacy manual override");
		expect(saved).toContain("done = false # untouched");
		expect(completionState(entries(load(path).doc, "items")[0] ?? doc.root)).toBe("not done");
	});

	it("adds two maximum i64 ratings without overflow and keeps hand edits", () => {
		const big =
			"# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\ntitle = 'Project'\nrating = 7 # inactive\ndone = false\n[[items.subtasks]]\ntitle = 'First'\nrating = 9223372036854775807 # keep\ndone = true\n[[items.subtasks]]\ntitle = 'Second'\nrating = 9223372036854775807\ndone = false\n";
		const path = fixture(big);
		const { doc, bytes } = load(path);
		const stats = refreshProgress(doc);
		expect(stats.toString()).toBe("[#####     ] 50% rated 9223372036854775807/18446744073709551614; unrated 0");
		replaceChecked(path, bytes, doc);
		const saved = text(path);
		expect(saved.startsWith("# student\ncode = 'IZP'\ntitle = 'Intro'\nprogress = \"[#####     ] 50%\"\nunrated = 0\n")).toBe(true);
		expect(saved).toContain("rating = 9223372036854775807 # keep\ndone = true");
		expect(saved).toContain("rating = 7 # inactive");
		expect(refreshProgress(doc).toString()).toBe(stats.toString());
		expect(text(path)).toBe(doc.toString());
	});

	it("rejects an unsafe nested path before refreshing stale bars", () => {
		const unsafe =
			"code = 'IZP'\ntitle = 'Intro'\nprogress = 'old' # keep\n[[items]]\nid = 'one'\ntitle = 'Project'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\nrating = 0\ndone = true\npath = '../outside.md'\n";
		const path = fixture(unsafe);
		expect(() => load(path)).toThrow("unsafe relative path");
		expect(text(path)).toBe(unsafe);
	});
});
