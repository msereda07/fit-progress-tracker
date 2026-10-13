import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Engine } from "../../src/engine/engine";
import { apply, scalar, strip } from "../../src/engine/storage/frontmatter";
import { makeRoot, put, read, snapshot, SEM } from "./helpers";

const DIR = `${SEM}/IZP-Intro`;
const KEYS: [string, string][] = [["fpt_id", "a"], ["fpt_done", "true"]];

async function projected(): Promise<{ engine: Engine; root: string; subject: string }> {
	const root = makeRoot();
	const engine = new Engine({ root });
	await engine.createSubject(SEM, "IZP", "Intro");
	await engine.addSection(SEM, "IZP", "Week");
	await engine.addItem(SEM, "IZP", "week", "note", "Read");
	await engine.addItem(SEM, "IZP", "week", "task", "Fileless");
	await engine.rate({ semester: SEM, subject: "IZP", item: "manual-1" }, 4);
	return { engine, root, subject: join(root, DIR) };
}

describe("note projection", () => {
	it("projects study state into frontmatter and keeps the body", async () => {
		const { engine, root } = await projected();
		const note = (): string => read(root, `${DIR}/read.md`);
		expect(note()).toBe(
			"---\nfpt_id: manual-1\nfpt_subject: IZP\nfpt_kind: item\nfpt_rating: 4\nfpt_rated: true\nfpt_done: false\nfpt_state: not done\n---\n# Read\n",
		);
		await engine.setDone({ semester: SEM, subject: "IZP", item: "manual-1" }, true);
		expect(note()).toContain("\nfpt_done: true\nfpt_state: done\n---\n");
		expect(note().endsWith("# Read\n")).toBe(true);
	});

	it("writes nothing on a second projection", async () => {
		const { engine, subject } = await projected();
		const before = snapshot(subject);
		expect(await engine.projectNotes(SEM, "IZP")).toEqual({ written: [], unchanged: 1, skipped: [] });
		expect(snapshot(subject)).toEqual(before);
	});

	it("keeps user frontmatter and body edits when reprojecting", async () => {
		const { engine, root, subject } = await projected();
		const path = join(subject, "read.md");
		const edited = `${readFileSync(path, "utf8").replace("---\n", "---\ntags:\n  - exam\n").replace("fpt_state: not done", "fpt_state: bogus")}\nMy own notes.\n`;
		writeFileSync(path, edited);
		expect((await engine.projectNotes(SEM, "IZP")).written).toEqual(["read.md"]);
		expect(read(root, `${DIR}/read.md`)).toBe(edited.replace("fpt_state: bogus", "fpt_state: not done"));
	});

	it("skips malformed frontmatter and leaves the file untouched", async () => {
		const { engine, root } = await projected();
		const malformed = "---\ntitle: open\n# Read\n";
		put(root, `${DIR}/read.md`, malformed);
		const result = await engine.projectNotes(SEM, "IZP");
		expect(result.skipped).toHaveLength(1);
		expect(result.skipped[0]?.path).toBe("read.md");
		expect(result.skipped[0]?.reason.startsWith("malformed-frontmatter")).toBe(true);
		expect(result.written).toEqual([]);
		expect(read(root, `${DIR}/read.md`)).toBe(malformed);
	});
});

describe("frontmatter splicing", () => {
	it("inserts a block and strips it back to the body", () => {
		const out = apply("# T\n", KEYS);
		expect(out).toBe("---\nfpt_id: a\nfpt_done: true\n---\n# T\n");
		expect(apply(out, KEYS)).toBe(out);
		expect(strip(Buffer.from(out)).toString()).toBe("# T\n");
	});

	it("replaces only fpt keys and keeps user lines, comments and CRLF", () => {
		const text = "---\r\ntags:\r\n  - x\r\nfpt_done: false\r\nfpt_old: 1\r\n# c\r\n---\r\nbody";
		const out = apply(text, KEYS);
		expect(out).toBe("---\r\ntags:\r\n  - x\r\nfpt_done: true\r\n# c\r\nfpt_id: a\r\n---\r\nbody");
		expect(strip(Buffer.from(out)).toString()).toBe("---\r\ntags:\r\n  - x\r\n# c\r\n---\r\nbody");
	});

	it("rejects malformed frontmatter and leaves such bytes alone when stripping", () => {
		expect(() => apply("---\na: 1\n", KEYS)).toThrow("unterminated frontmatter");
		expect(() => apply("---\njust text\n---\n", KEYS)).toThrow("not a flat mapping");
		expect(strip(Buffer.from("---\na: 1\n")).toString()).toBe("---\na: 1\n");
	});

	it("quotes scalars that YAML would misread", () => {
		expect([scalar("not done"), scalar("true"), scalar("a: b")]).toEqual(["not done", '"true"', '"a: b"']);
	});
});
