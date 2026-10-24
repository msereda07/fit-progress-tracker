// Ports of the in-source tests 2-4 of src/cli.rs: the `--live select` destination, the shell's active semester
// before the browser starts, and the live fixture pipeline followed by real study commands through `execute`.
// (Test 1, error classification, is in error-code.test.ts; test 2 also has a Phase 2 copy in packages/cli.)
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dispatch, execute, Out } from "../../cli/src/main";
import { selectionDestination } from "../../cli/src/select";
import { collectWith, finishCollection } from "../src/import/live";
import { newLimits } from "../src/net/errors";
import { load, newSubject, publishNew } from "../src/storage/manifest";
import { ensureDir } from "../src/storage/workspace";
import { fixture, reply, runCleanups, Server, session, stage } from "./net-helpers";

afterEach(runCleanups);

describe("cli", () => {
	it("should_keep_active_destination_and_reuse_existing_subject_with_czech_title", () => {
		const semester = path.join(stage().root, "2026-2027/winter");
		ensureDir(semester);
		const found = selectionDestination(semester, "IFJ", "Formální jazyky a překladače (IFJ 26/27Z)");
		expect(path.basename(found)).toBe("IFJ-Formalni-jazyky-a-prekladace");
		ensureDir(found);
		publishNew(path.join(found, "IFJ.toml"), newSubject("IFJ", "My subject"));
		expect(selectionDestination(semester, "IFJ", "Renamed title")).toBe(found);
		const other = path.join(semester, "IFJ-Other");
		ensureDir(other);
		publishNew(path.join(other, "IFJ.toml"), newSubject("IFJ", "Other"));
		expect(() => selectionDestination(semester, "IFJ", "Any")).toThrow();
	});

	it("should_preserve_shell_active_semester_over_malformed_preference_before_live_browser", async () => {
		const root = stage().root;
		ensureDir(path.join(root, "2026-2027/winter"));
		fs.writeFileSync(path.join(root, ".fpt.toml"), "bad=[\n");
		const error = await dispatch(root, ["import-moodle", "--live", "select", "--browser", "/does/not/exist"], "2026-2027/winter", new Out(false)).then(
			() => "",
			(e: unknown) => (e as Error).message,
		);
		expect(error).toContain("browser-start-failed");
		expect(fs.readFileSync(path.join(root, ".fpt.toml"), "utf8")).toBe("bad=[\n");
	});

	it("should_run_live_fixture_pipeline_then_use_actual_study_commands", async () => {
		const server = await Server.start((origin) => {
			const html = fixture("ial-course.html")
				.replaceAll("https://moodle.vut.cz", origin)
				.replaceAll("/pluginfile.php/1372005/mod_folder/intro/02_2026_ADT_seznamy.pdf", "/not-file.html")
				.replaceAll("/pluginfile.php/1372005/mod_folder/intro/03_2026_Zasobnik_fronta.pdf", "/not-file.html");
			return [reply(200, "Content-Type: text/html\r\n", html, true), reply(200, "Content-Type: application/pdf\r\n", "%PDF-1.4", true), reply(403, "", "denied", true)];
		});
		const root = stage().root;
		const target = { url: server.url("/course/view.php?id=302503"), courseId: "302503" };
		const collected = await collectWith(session(server), target, null, newLimits(0, 1n), stage(), new Out(false), async () => null);
		const destination = path.join(root, "2026-2027/winter/IAL-Algoritmy");
		const report = await finishCollection(collected, destination, new Out(false));
		const id = load(report.manifest)
			.doc.root.aot("items")
			?.find((t) => t.str("kind") === "file")
			?.str("id") as string;
		const options = new Map([
			["--semester", "2026-2027/winter"],
			["--subject", "IAL"],
			["--item", id],
			["--rating", "7"],
		]);
		await execute(root, "rate", options, new Out(false));
		options.delete("--rating");
		await execute(root, "done", options, new Out(false));
		const jsonOut = new Out(true);
		await finishCollection(collected, destination, jsonOut);
		expect(jsonOut.warnings.length, JSON.stringify(jsonOut.warnings)).toBe(1);
		expect(jsonOut.warnings[0]?.source_id).toBe("");
		expect(jsonOut.warnings[0]?.code).toBe("live-summary");
		expect(jsonOut.warnings[0]?.message.startsWith("live: protected_published=")).toBe(true);
		const item = load(report.manifest).doc.root.aot("items")?.find((t) => t.str("id") === id);
		expect(item?.value("rating")).toBe(7n);
		expect(item?.bool("done")).toBe(true);
	});
});
