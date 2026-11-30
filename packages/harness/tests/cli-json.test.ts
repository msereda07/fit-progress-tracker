import * as fs from "node:fs";
import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import { collection, envelope, FixtureDir, readText, runCli } from "../src/index";

const SEM = "2026-2027/winter";

/** Runs the CLI in JSON mode; asserts the envelope contract shared by every call. */
function json(root: FixtureDir, args: readonly string[]): any {
	return envelope(runCli(["--root", root.path, "--json", ...args]));
}

function study(root: FixtureDir, command: string, extra: readonly string[]): any {
	return json(root, [command, "--semester", SEM, "--subject", "IZP", ...extra]);
}

function subjectWithSubtasks(root: FixtureDir): string {
	const created = json(root, ["create-subject", "--semester", SEM, "--code", "IZP", "--title", "Intro"]);
	expect(study(root, "add-section", ["--title", "Week"]).result.id).toBe("week");
	const added = study(root, "add", ["--section", "week", "--kind", "task", "--title", "Study"]);
	expect(added.result.id).toBe("manual-1");
	expect(added.result.note).toBeNull();
	for (const [title, rating] of [
		["Spec", "3"],
		["Impl", "4"],
	]) {
		const sub = study(root, "add-subtask", ["--section", "week", "--item", "Study", "--title", title!, "--rating", rating!]);
		expect(sub.result.address).toBe(`Study/${title}`);
	}
	return created.result.manifest;
}

describe("cli_json", () => {
	it("lists a page-section's parent and where it was found, and refuses an unknown parent", () => {
		const root = new FixtureDir();
		const manifest = json(root, ["create-subject", "--semester", SEM, "--code", "IZP", "--title", "Intro"]).result.manifest;
		expect(study(root, "add-section", ["--title", "Week"]).result.id).toBe("week");
		const base = readText(manifest);
		const page = (parent: string) =>
			`${base}\n[[sections]]\nid = "page-section-1"\ntitle = "Course web"\nparent = "${parent}"\nfound_in = "IZP.md"\nfound_anchor = "cm-5"\n`;
		fs.writeFileSync(manifest, page("week"));
		for (const command of ["list-items", "list-sections"]) {
			const sections: any[] = study(root, command, []).result.sections;
			expect(sections.find((s) => s.id === "page-section-1"), command).toMatchObject({ parent: "week", found_in: "IZP.md", found_anchor: "cm-5" });
			const week = sections.find((s) => s.id === "week");
			expect(["parent", "found_in", "found_anchor"].filter((k) => k in week), command).toEqual([]);
		}
		fs.writeFileSync(manifest, page("gone"));
		const refused = envelope(runCli(["--root", root.path, "--json", "list-items", "--semester", SEM, "--subject", "IZP"]));
		expect(refused.ok, JSON.stringify(refused)).toBe(false);
		expect(JSON.stringify(refused.error)).toContain("unknown parent");
	});

	it("study_commands_return_item_tree_and_weighted_progress", () => {
		const root = new FixtureDir();
		const manifest = subjectWithSubtasks(root);
		const done = study(root, "done", ["--section", "week", "--item", "manual-1/Spec", "--set", "true"]);
		expect(done.result.done).toBe(true);
		expect(done.result.progress.completed_weight).toBe(3);
		expect(done.result.progress.total_weight).toBe(7);
		expect(done.result.progress.percent).toBe(42);

		const listed = study(root, "list-items", []).result;
		expect(listed.subject.code).toBe("IZP");
		expect(listed.subject.manifest).toBe(manifest);
		expect(listed.sections[0].id).toBe("week");
		expect(listed.sections[0].path).toBeNull();
		const item = listed.items[0];
		expect(item.address).toBe("manual-1");
		expect(item.number).toBe("1");
		expect(item.status).toBe("FILELESS");
		expect(item.state).toBe("working");
		expect(item.progress.rated_items).toBe(2);
		const spec = item.subtasks[0];
		expect(spec.address).toBe("manual-1/Spec");
		expect(spec.number).toBe("1.1");
		expect(spec.section).toBe("week");
		expect([spec.rating, spec.done]).toEqual([3, true]);
		expect(item.subtasks[1].state).toBe("not done");

		const rated = study(root, "rate", ["--section", "week", "--item", "1.2", "--rating", "5"]);
		expect(rated.result.progress.total_weight).toBe(8);
		// Rust parses the whole manifest and unwraps `doc["items"][0]["subtasks"].as_array_of_tables()`.
		const text = readText(manifest);
		const doc: any = parse(text, { integersAsBigInt: true });
		expect(text, "subtasks must be an array of tables, not inline").toMatch(/^\[\[items\.subtasks\]\]/m);
		expect(text).not.toMatch(/^\s*subtasks\s*=/m);
		const subtasks = doc.items[0].subtasks;
		expect(subtasks.length).toBe(2);
		expect(subtasks[0].done).toBe(true);
		expect(subtasks[1].rating).toBe(5n);

		const subjects = json(root, ["list-subjects", "--semester", SEM]).result;
		expect(subjects.subjects[0].moodle_source_id).toBeNull();
		expect(subjects.subjects[0].progress.total_weight).toBe(8);
		expect(json(root, ["list-semesters"]).result.semesters[0]).toBe(SEM);
	});

	it("done_set_is_idempotent_and_cannot_reopen_parent_completed_by_children", () => {
		const root = new FixtureDir();
		const manifest = subjectWithSubtasks(root);
		const set = ["--section", "week", "--item", "Study/Spec", "--set", "true"];
		expect(study(root, "done", set).result.done).toBe(true);
		let before = fs.readFileSync(manifest);
		expect(study(root, "done", set).result.done).toBe(true);
		expect(fs.readFileSync(manifest).equals(before)).toBe(true);
		const working = study(root, "done", ["--section", "week", "--item", "Study", "--set", "false"]);
		expect(working.result.done).toBe(false);
		expect(fs.readFileSync(manifest).equals(before)).toBe(true);

		study(root, "done", ["--section", "week", "--item", "Study/Impl", "--set", "true"]);
		before = fs.readFileSync(manifest);
		const reopen = study(root, "done", ["--section", "week", "--item", "Study", "--set", "false"]);
		expect(reopen.error.code).toBe("failed");
		expect(fs.readFileSync(manifest).equals(before)).toBe(true);
		const invalid = study(root, "done", ["--item", "Study", "--set", "yes"]);
		expect(invalid.error.code).toBe("usage");
	});

	it("errors_and_interactive_commands_are_reported_as_json", () => {
		const root = new FixtureDir();
		expect(json(root, ["list-semesters"]).result.semesters).toEqual([]);
		expect(json(root, ["list-subjects", "--semester", SEM]).result.subjects).toEqual([]);
		json(root, ["create-subject", "--semester", SEM, "--code", "IZP", "--title", "Intro"]);
		const cases: [string[], string][] = [
			[["rate", "--semester", SEM, "--subject", "IFJ"], "failed"],
			[["rate", "--semester", SEM, "--subject", "IZP"], "usage"],
			[["rate", "--semester", SEM, "--subject", "IZP", "--item", "x", "--rating", "11"], "usage"],
			[["rate", "--semester", SEM, "--subject", "IZP", "--item", "x", "--rating", "2"], "failed"],
			[["list-items", "--semester", SEM, "--bogus", "1"], "usage"],
			[["frobnicate"], "usage"],
			[[], "usage"],
			[["help"], "usage"],
			[["import-moodle", "--live", "select"], "usage"],
		];
		for (const [args, code] of cases) {
			const value = json(root, args);
			expect(value.ok, JSON.stringify(args)).toBe(false);
			expect(value.error.code, `${JSON.stringify(args)}: ${JSON.stringify(value)}`).toBe(code);
			expect(typeof value.error.message, JSON.stringify(value)).toBe("string");
			expect(value.error.message.length).toBeGreaterThan(0);
		}
	});

	it("saved_import_exposes_sections_sources_and_unavailable_attachments", () => {
		const input = collection();
		fs.rmSync(input.join("Přednášky/Prezentace k přednáškám/02_2026_ADT_seznamy.pdf"));
		const root = new FixtureDir();
		const destination = root.join("2026-2027/winter/IAL-Algoritmy");
		const imported = json(root, ["import-moodle", "--html", input.join("course.html"), "--destination", destination]);
		expect(imported.result.mode).toBe("offline");
		expect(imported.result.root_note).toBe("IAL.md");
		expect(imported.warnings.some((w: any) => w.code === "unavailable-file"), JSON.stringify(imported)).toBe(true);

		const listed = json(root, ["list-items", "--semester", SEM, "--subject", "IAL"]).result;
		for (const section of listed.sections) {
			expect(typeof section.path === "string" && typeof section.source_url === "string", JSON.stringify(section)).toBe(true);
		}
		// Imported Moodle sections name their section-hub note, which exists on disk.
		const hubs = listed.sections.filter((s: any) => s.hub_path !== undefined);
		expect(hubs.length).toBeGreaterThan(0);
		for (const s of hubs) expect(fs.existsSync(`${listed.subject.folder}/${s.hub_path}`), s.hub_path).toBe(true);
		const items: any[] = listed.items;
		expect(
			items.every((i) => typeof i.source_url === "string"),
			JSON.stringify(listed),
		).toBe(true);
		for (const item of items) expect(Array.isArray(item.attachments), JSON.stringify(item)).toBe(true);
		const attachments: any[] = items.flatMap((i) => i.attachments);
		const published = attachments.find((a) => typeof a.path === "string" && a.path.endsWith("01_2026_Uvod_a_slozitost.pdf"));
		expect(published, "published attachment").toBeDefined();
		expect(fs.statSync(`${destination}/${published.path}`).isFile()).toBe(true);
		const missing = attachments.find((a) => a.status === "unavailable");
		expect(missing, "unavailable attachment").toBeDefined();
		expect(missing.path).toBeNull();
		expect(typeof missing.diagnostic, JSON.stringify(missing)).toBe("string");
		expect(missing.diagnostic.length).toBeGreaterThan(0);
	});
});
