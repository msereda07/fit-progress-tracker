import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Engine } from "../../src/engine/engine";
import { makeRoot, put, read, SEM } from "./helpers";

function manifest(root: string, folder: string, file: string, code: string): void {
	put(root, `${SEM}/${folder}/${file}`, `code = '${code}'\ntitle = 'T'\n[[items]]\nid = 'one'\ndone = false\n`);
}

describe("subject discovery", () => {
	it("lists and edits an adopted folder whatever it is called", async () => {
		const root = makeRoot();
		manifest(root, "Algoritmy", "IAL.toml", "IAL");
		put(root, `${SEM}/Algoritmy/.fit-state.toml`, "not valid = [\n");
		const engine = new Engine({ root });
		expect((await engine.listSubjects(SEM)).map((s) => s.code)).toEqual(["IAL"]);

		const ref = { semester: SEM, subject: "IAL", item: "one" };
		await engine.rate(ref, 3);
		await engine.setDone(ref, true);
		const text = read(root, `${SEM}/Algoritmy/IAL.toml`);
		expect(text).toContain("rating = 3");
		expect(text).toContain("done = true");
		await expect(engine.createSubject(SEM, "IAL", "Again")).rejects.toThrow("subject code already exists");
	});

	it("rejects a folder prefix that disagrees with the manifest", async () => {
		const root = makeRoot();
		manifest(root, "IZP-Intro", "IFJ.toml", "IFJ");
		await expect(new Engine({ root }).listSubjects(SEM)).rejects.toThrow("must match");
	});

	it("rejects two subject manifests in one folder and names both", async () => {
		const root = makeRoot();
		manifest(root, "Mixed", "IAL.toml", "IAL");
		manifest(root, "Mixed", "IZP.toml", "IZP");
		const error = await new Engine({ root }).listSubjects(SEM).catch((e: Error) => e);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toMatch(/IAL\.toml.*IZP\.toml/);
	});

	it("rejects a duplicate code across folders when selecting a subject", async () => {
		const root = makeRoot();
		manifest(root, "Algoritmy", "IAL.toml", "IAL");
		manifest(root, "IAL-Other", "IAL.toml", "IAL");
		await expect(new Engine({ root }).setDone({ semester: SEM, subject: "IAL", item: "one" }, true)).rejects.toThrow(
			"duplicate subject code",
		);
	});

	it("ignores unrelated toml files and lists both terms", async () => {
		const root = makeRoot();
		manifest(root, "Algoritmy", "IAL.toml", "IAL");
		writeFileSync(join(root, SEM, "Algoritmy", "settings.toml"), "x = 1\n");
		put(root, "2026-2027/summer/placeholder.txt", "");
		put(root, "not-a-year/winter/x.txt", "");
		const engine = new Engine({ root });
		expect(await engine.listSemesters()).toEqual([SEM, "2026-2027/summer"]);
		expect((await engine.listSubjects(SEM)).length).toBe(1);
	});
});
