import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { Backend } from "../src/backend";

it("projects a rating and completion before notifying other views", async () => {
	const root = await mkdtemp(join(tmpdir(), "fit-projection-"));
	const semester = "2026-2027/winter";
	const folder = join(root, semester, "IAL");
	try {
		await mkdir(folder, { recursive: true });
		await writeFile(join(folder, "lecture.md"), "# Lecture\n\nMy notes stay here.\n");
		const changes: string[] = [];
		const backend = new Backend({
			binary: process.env.FPT_BIN ?? resolve("../target/debug/fit-progress-tracker"),
			root,
			onStudyChanged: async () => {
				changes.push(await readFile(join(folder, "lecture.md"), "utf8"));
			},
		});
		const plan = await backend.adoptPlan(semester, `${semester}/IAL`);
		await backend.adoptApply({ semester, folder: `${semester}/IAL`, baseSha256: plan.base_sha256 });
		const snapshot = await backend.listItems(semester, "IAL");
		const item = snapshot.items[0];
		expect(item).toBeDefined();
		if (item.address === null) throw new Error("Adopted item must have an address");
		const ref = { semester, subject: "IAL", section: item.section, item: item.address };
		await backend.rate(ref, 7);
		await backend.setDone(ref, true);
		expect(changes).toHaveLength(2);
		expect(changes[0]).toContain("fpt_rating: 7");
		expect(changes[1]).toContain("fpt_done: true");
		expect(changes[1]).toContain("fpt_state: done");
		expect(changes[1]).toContain("# Lecture\n\nMy notes stay here.\n");
		expect(await readFile(join(folder, "IAL.toml"), "utf8")).toContain("rating = 7");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
