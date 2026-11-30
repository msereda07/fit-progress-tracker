import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { collection, finished, FixtureDir, ndjson, spawnCli, withDeadline, type CliOutput } from "../src/index";

/** Runs the CLI with piped stdin kept open until the process exits. */
async function run(root: FixtureDir, flags: readonly string[], args: readonly string[]): Promise<{ output: CliOutput; lines: any[] }> {
	const child = spawnCli(["--root", root.path, ...flags, ...args]);
	child.stdin.on("error", () => {});
	const output = await withDeadline(finished(child), 60_000, "CLI exit");
	child.stdin.destroy();
	return { output, lines: ndjson(output.stdout) };
}

function savedImport(input: FixtureDir, root: FixtureDir): string[] {
	return ["import-moodle", "--html", input.join("course.html"), "--destination", root.join("subject")];
}

describe("import_events", () => {
	it("should_print_events_before_one_final_envelope_for_saved_import", async () => {
		const [input, root] = [collection(), new FixtureDir()];
		fs.rmSync(input.join("Přednášky/Prezentace k přednáškám/03_2026_Zasobnik_fronta.pdf"));
		const args = savedImport(input, root);
		const { output, lines } = await run(root, ["--json", "--events"], args);
		expect(output.status, JSON.stringify(lines)).toBe(0);
		expect(output.stderr).toBe("");
		const envelope = lines[lines.length - 1];
		const events = lines.slice(0, -1);
		expect(envelope.ok).toBe(true);
		expect(envelope.command).toBe("import-moodle");
		expect(lines.filter((l) => "ok" in l).length).toBe(1);
		expect(events.length).toBeGreaterThan(0);
		for (const event of events) {
			expect(event.v).toBe(1);
			expect(["phase", "count", "file"]).toContain(event.event);
			expect("ok" in event).toBe(false);
		}
		expect(events[0].event).toBe("phase");
		expect(events[0].phase).toBe("pages");
		const workItems = envelope.result.work_items;
		const published = events.find((e) => e.event === "count" && e.phase === "publish");
		expect(published).toBeDefined();
		expect(published.done).toBe(workItems);
		expect(published.total).toBe(workItems);
		const files = events.filter((e) => e.event === "file");
		expect(files.some((e) => e.outcome === "downloaded")).toBe(true);
		expect(files.some((e) => e.outcome === "failed")).toBe(true);

		const second = await run(root, ["--json", "--events"], args);
		expect(second.output.status).toBe(0);
		const repeated = second.lines.filter((e) => e.event === "file");
		expect(repeated.some((e) => e.outcome === "unchanged")).toBe(true);
		expect(repeated.some((e) => e.outcome === "downloaded")).toBe(false);
	});

	it("should_keep_json_without_events_to_exactly_one_line", async () => {
		const [input, root] = [collection(), new FixtureDir()];
		const { output, lines } = await run(root, ["--json"], savedImport(input, root));
		expect(output.status).toBe(0);
		expect(lines.length).toBe(1);
	});

	it("should_reject_events_without_json_as_usage", async () => {
		const [input, root] = [collection(), new FixtureDir()];
		const { output } = await run(root, ["--events"], savedImport(input, root));
		expect(output.status).not.toBe(0);
		expect(output.stdout).toBe("");
		expect(output.stderr).toContain("--events requires --json");
		expect(fs.existsSync(root.join("subject"))).toBe(false);
	});
});
