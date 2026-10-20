import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { finished, FixtureDir, ndjson, spawnCli, withDeadline } from "../src/index";

const SEMESTER = "2026-2027/winter";
const FILES = 500;

describe("adopt_cancel", () => {
	it("should_cancel_adopt_apply_when_cancel_arrives_while_indexing", async () => {
		const root = new FixtureDir("fpt-adopt-cancel");
		const folder = `${SEMESTER}/IAL-Cancel`;
		for (let i = 0; i < FILES; i++) root.write(`${folder}/file-${String(i).padStart(4, "0")}.txt`, `file ${i}\n`);

		const child = spawnCli([
			"--root", root.path, "--json", "--events",
			"adopt", "--semester", SEMESTER, "--folder", folder, "--apply", "--base-sha256", "none",
		]);
		child.stdin.on("error", () => {});
		// React to the index phase line itself: cancel is written the moment indexing is announced.
		let seen = "";
		let sent = false;
		child.stdout.on("data", (chunk: Buffer) => {
			seen += chunk.toString("utf8");
			if (!sent && seen.includes('"phase":"index"')) {
				sent = true;
				child.stdin.write("cancel\n");
			}
		});
		const output = await withDeadline(finished(child), 60_000, "CLI exit");
		child.stdin.destroy();

		expect(sent, output.stdout).toBe(true);
		expect(output.stderr).toBe("");
		const lines = ndjson(output.stdout);
		const envelope = lines[lines.length - 1];
		expect(envelope.ok, output.stdout).toBe(false);
		expect(envelope.error.code).toBe("cancelled");
		expect(envelope.error.message).toBe("adopt: cancelled; stage: index");
		expect(output.status).toBe(1);
		expect(fs.existsSync(root.join(folder, "IAL.toml"))).toBe(false);
		expect(fs.readdirSync(root.join(folder)).filter((n) => n.endsWith(".toml"))).toEqual([]);
	});
});
