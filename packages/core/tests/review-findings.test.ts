// Regression tests for the differences an independent review found between packages/core and the Rust
// implementation. Expected values were checked against the Rust CLI (`target/debug/fit-progress-tracker`)
// and, for TOML bytes, against tools/toml-fuzz (see toml-review.test.ts).

import * as fs from "node:fs";
import fsCjs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as nodePath from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Engine, toJson } from "../src/engine";
import { itemJson } from "../src/json";
import { natural } from "../src/storage/adopt-scan";
import { statuses } from "../src/storage/discovery";
import { entries, load, publishNew, replaceChecked } from "../src/storage/manifest";
import { createNote } from "../src/storage/notes";
import { project } from "../src/storage/projection";
import { TomlDocument } from "../src/toml/document";
import { makeRoot, put, SEM } from "./helpers";

const MANIFEST = `${SEM}/IZP-Intro/IZP.toml`;

const item = (id: string, extra = ""): string =>
	`[[items]]\nid = '${id}'\nsection = 'week'\nkind = 'task'\ntitle = 'T${id}'\ndone = ${id === "a"}\n${extra}`;
const manifest = (head: string, body: string): string =>
	`code = 'IZP'\ntitle = 'Intro'\n${head}[[sections]]\nid = 'week'\ntitle = 'Week'\n${body}`;

/** Writes a subject manifest and returns the workspace root and the manifest path. */
function subject(text: string): { root: string; path: string } {
	const root = makeRoot();
	return { root, path: put(root, MANIFEST, text) };
}

function message(action: () => unknown): string {
	try {
		action();
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
	return "(no error)";
}

describe("finding 2: an invalid manifest is never written", () => {
	function broken(): TomlDocument {
		const doc = TomlDocument.parse("a = 1\n");
		const line = doc.root.lines[0];
		if (line === undefined) throw new Error("fixture");
		line.raw = "a = = 1\n";
		return doc;
	}

	it("publishNew refuses to create the file", () => {
		const path = nodePath.join(makeRoot(), "X.toml");
		expect(message(() => publishNew(path, broken()))).toContain("TOML parse error");
		expect(fs.existsSync(path)).toBe(false);
	});

	it("replaceChecked leaves the old bytes in place", () => {
		const path = nodePath.join(makeRoot(), "X.toml");
		fs.writeFileSync(path, "a = 1\n");
		expect(message(() => replaceChecked(path, Buffer.from("a = 1\n"), broken()))).toContain("TOML parse error");
		expect(fs.readFileSync(path, "utf8")).toBe("a = 1\n");
		expect(fs.readdirSync(nodePath.dirname(path))).toEqual(["X.toml"]);
	});
});

describe("finding 3: load validates imported artifacts like Rust", () => {
	const M = "[moodle]\nsource_id='c1'\n";
	const art = (id: string, extra = "", owner = "c1", url = `https://m.example/${id}.pdf`): string =>
		`[[artifacts]]\nid='${id}'\nowner_source_id='${owner}'\nsource_url='${url}'\nstatus='local'\n${extra}`;
	const versions = (n: number): string =>
		Array.from({ length: n }, (_, i) => `[[artifacts.versions]]\npath='f${i + 1}.pdf'\nsource_baseline='b${i + 1}'\nrendered_baseline='r${i + 1}'\n`).join("");
	const review = (previous: number, published: number): string =>
		`[[artifacts.reviews]]\nid='review-1'\nkind='update'\nstate='pending'\nprevious_version=${previous}\npublished_version=${published}\nlocal_path='f1.pdf'\nincoming_path='f2.pdf'\nprevious_source_baseline='b1'\nprevious_rendered_baseline='r1'\nreason='changed'\n`;

	const failing: [string, string, string][] = [
		["artifact without owner_source_id", manifest(M, `${item("a")}[[artifacts]]\nid='x1'\nsource_url='https://m.example/f.pdf'\nstatus='local'\n`), "invalid or missing owner_source_id"],
		["artifact with a foreign owner", manifest(M, item("a") + art("x1", "", "zzz")), "foreign artifact owner"],
		["duplicate artifact id", manifest(M, item("a") + art("x1") + art("x1")), "invalid or duplicate artifact ID"],
		["artifact id with a foreign character", manifest(M, item("a") + art("x_1")), "invalid or duplicate artifact ID"],
		["status outside the known set", manifest(M, item("a") + art("x1").replace("'local'", "'weird'")), "invalid artifact status"],
		["source URL with a secret query key", manifest(M, item("a") + art("x1", "", "c1", "https://m.example/f.pdf?sesskey=1")), "invalid artifact source URL"],
		["same owner and URL under two ids", manifest(M, item("a") + art("x1", "", "c1", "https://m.example/f.pdf#a") + art("x2", "", "c1", "https://m.example/f.pdf#b")), "duplicate artifact source URL"],
		["unknown work item", manifest(M, item("a") + art("x1", "work_item_id='zzz'\n")), "unknown artifact work reference"],
		["version without a rendered baseline", manifest(M, item("a") + art("x1", "[[artifacts.versions]]\npath='f.pdf'\nsource_baseline='b'\n")), "invalid or missing rendered_baseline"],
		["inline versions array", manifest(M, item("a") + art("x1", "versions=[]\n")), "invalid artifact versions"],
		["unknown comparison reason", manifest(M, item("a") + art("x1", "comparison_status='unverified'\ncomparison_reason='nope'\n")), "invalid comparison metadata"],
		["reviews without versions", manifest(M, item("a") + art("x1", "[[artifacts.reviews]]\nstate='pending'\n")), "reviews without versions"],
		["review versions out of order", manifest(M, item("a") + art("x1", versions(2) + review(2, 1))), "invalid review version order"],
	];

	it.each(failing)("rejects %s", (_name, text, expected) => {
		const { path } = subject(text);
		expect(message(() => load(path))).toBe(expected);
	});

	const accepted: [string, string][] = [
		["artifacts with versions and a review", manifest(M, item("a") + art("x1", versions(2) + review(1, 2)))],
		["the same URL under another owner", manifest(M, item("a") + art("x1", "", "c1", "https://m.example/f.pdf") + art("x2", "", "c1:cm:2", "https://m.example/f.pdf"))],
		["picked-link owners without a Moodle source", manifest("", item("a") + art("x1", "work_item_id='a'\n", "extra:IZP") + art("x2", "", "extra:IZP::k"))],
	];

	it.each(accepted)("accepts %s", (_name, text) => {
		const { path } = subject(text);
		expect(() => load(path)).not.toThrow();
	});
});

describe("finding 6: integers beyond 2^53 stay exact", () => {
	it("toJson writes bigint as exact digits and leaves everything else to JSON.stringify", () => {
		const value = { a: BigInt("9223372036854775807"), b: [BigInt(-5), 3, "x"], c: { d: null }, e: "\u0000bigint:1" };
		expect(toJson(value)).toBe('{"a":9223372036854775807,"b":[-5,3,"x"],"c":{"d":null},"e":"\\u0000bigint:1"}');
		expect(toJson({ a: BigInt(1) }, 2)).toBe('{\n  "a": 1\n}');
	});

	async function listed(ratings: [string, string][]): Promise<string> {
		const body = ratings.map(([id, rating]) => item(id, `rating = ${rating}\n`)).join("");
		const { root } = subject(manifest("", body));
		return toJson(await new Engine({ root }).listItems(SEM, "IZP"));
	}

	it("keeps i64::MAX in ratings and progress", async () => {
		const text = await listed([["a", "9223372036854775807"], ["b", "0"]]);
		expect(text).toContain('"rating":9223372036854775807');
		expect(text).toContain('"completed_weight":9223372036854775807');
		expect(text).toContain('"total_weight":9223372036854775807');
	});

	it("keeps 2^53 + 1", async () => {
		const text = await listed([["a", "9007199254740993"], ["b", "1"], ["c", "9007199254740993"]]);
		expect(text).toContain('"rating":9007199254740993');
		expect(text).toContain('"completed_weight":9007199254740993');
		expect(text).toContain('"total_weight":18014398509481987');
	});

	it("still reports small values as plain numbers", async () => {
		const result = await new Engine({ root: subject(manifest("", item("a", "rating = 3\n"))).root }).listItems(SEM, "IZP");
		expect(result.items[0]?.rating).toBe(3);
		expect(result.progress.total_weight).toBe(3);
	});
});

const linux = it.skipIf(process.platform !== "linux");

/** `dir/name` where `name` is raw bytes (not necessarily UTF-8). */
function rawPath(dir: string, name: number[]): Buffer {
	return Buffer.concat([Buffer.from(`${dir}/`), Buffer.from(name)]);
}

describe("finding 7: names that are not valid UTF-8", () => {
	const BAD_FILE = [0x62, 0xff, 0x2e, 0x74, 0x78, 0x74]; // b\xff.txt
	const BAD_DIR = [0x64, 0xfe]; // d\xfe

	function withBadNames(): { root: string; folder: string } {
		const { root, path } = subject(manifest("", item("a", "rating = 1\n")));
		const folder = nodePath.dirname(path);
		fs.writeFileSync(rawPath(folder, BAD_FILE), "x");
		fs.mkdirSync(rawPath(folder, BAD_DIR));
		return { root, folder };
	}

	linux("list-items reports them with U+FFFD like to_string_lossy and descends into the folder", async () => {
		const { root, folder } = withBadNames();
		fs.writeFileSync(Buffer.concat([rawPath(folder, BAD_DIR), Buffer.from("/in.txt")]), "x");
		fs.writeFileSync(`${folder}/ok.txt`, "x");
		const result = await new Engine({ root }).listItems(SEM, "IZP");
		expect(result.untracked).toEqual(["b\uFFFD.txt", "d\uFFFD/in.txt", "ok.txt"]);
	});

	linux("adopt skips them as non-utf8-name and never descends", async () => {
		const { root, folder } = withBadNames();
		fs.writeFileSync(Buffer.concat([rawPath(folder, BAD_DIR), Buffer.from("/in.txt")]), "x");
		fs.writeFileSync(`${folder}/ok.txt`, "x");
		fs.rmSync(`${folder}/IZP.toml`);
		const plan = await new Engine({ root }).adoptPlan(SEM, `${SEM}/IZP-Intro`);
		expect(plan.items.map((i) => i.path)).toEqual(["ok.txt"]);
		expect(plan.skipped).toEqual(
			expect.arrayContaining([
				{ path: "b\uFFFD.txt", reason: "non-utf8-name" },
				{ path: "d\uFFFD", reason: "non-utf8-name" },
			]),
		);
		expect(plan.skipped).toHaveLength(2);
	});

	linux("a subject folder with such a name does not break listing the other subjects", async () => {
		// Rust descends into it; TS cannot address it with a string path and ignores it (known deviation).
		const { root } = subject(manifest("", item("a", "rating = 1\n")));
		fs.mkdirSync(rawPath(`${root}/${SEM}`, [0x51, 0xff, 0x2d, 0x78]));
		const subjects = await new Engine({ root }).listSubjects(SEM);
		expect(subjects.map((s) => s.code)).toEqual(["IZP"]);
	});

	linux("a duplicate-code check sees a manifest inside such a folder", async () => {
		const root = makeRoot();
		const semester = nodePath.join(root, SEM);
		fs.mkdirSync(Buffer.concat([Buffer.from(`${semester}/`), Buffer.from([0x51, 0xff])]), { recursive: true });
		fs.writeFileSync(Buffer.concat([Buffer.from(`${semester}/`), Buffer.from([0x51, 0xff]), Buffer.from("/IZP.toml")]), "code='IZP'\ntitle='x'\n");
		fs.mkdirSync(`${semester}/IZP-Intro`);
		fs.writeFileSync(`${semester}/IZP-Intro/a.txt`, "x");
		const failure = await new Engine({ root })
			.adoptApply({ semester: SEM, folder: `${SEM}/IZP-Intro`, baseSha256: "none" })
			.then(() => "(applied)")
			.catch((error: Error) => error.message);
		expect(failure).toBe("subject code already exists: IZP");
	});
});

describe("finding 8: ordering follows Rust byte and component order", () => {
	async function titles(files: [string, string][]): Promise<string[]> {
		const root = makeRoot();
		for (const [path, title] of files) put(root, `${SEM}/${path}`, `code='${nodePath.basename(path, ".toml")}'\ntitle='${title}'\n`);
		return (await new Engine({ root }).listSubjects(SEM)).map((s) => s.title);
	}

	it("sorts subject manifests by path component, not by the joined string", async () => {
		expect(await titles([["A-b/A.toml", "second"], ["A/A.toml", "first"]])).toEqual(["first", "second"]);
	});

	it("sorts subject folders by UTF-8 bytes, not UTF-16 units", async () => {
		// U+1F600 is above U+FF21 in UTF-8 but below it in UTF-16.
		expect(await titles([["\u{1F600}/X.toml", "emoji"], ["\uFF21/Y.toml", "wide"]])).toEqual(["wide", "emoji"]);
	});

	it("natural() compares by code point and breaks ties by bytes", () => {
		expect(natural("\u{1F600}", "\uFF21")).toBeGreaterThan(0);
		expect(natural("a", "B")).toBeLessThan(0);
		expect(natural("a", "A")).toBeGreaterThan(0);
		expect(natural("2 a", "02 c")).toBeLessThan(0);
		expect(natural("02 c", "10 b")).toBeLessThan(0);
	});

	it("sorts untracked paths by bytes", () => {
		const { path } = subject(manifest("", ""));
		const folder = nodePath.dirname(path);
		for (const name of ["\u{1F600}.txt", "\uFF21.txt", "A-b/x", "A/x"]) put(folder, name, "x");
		const { doc } = load(path);
		expect(statuses(folder, doc).untracked).toEqual(["A-b/x", "A/x", "\uFF21.txt", "\u{1F600}.txt"]);
	});
});

describe("finding 9: JSON shapes", () => {
	it("reports null code and title when the manifest has none", async () => {
		const { root } = subject("[[sections]]\nid='w'\ntitle='W'\n".replace("[[sections]]", "code = 'IZP'\n[[sections]]"));
		const result = await new Engine({ root }).listItems(SEM, "IZP");
		expect(result.subject).toMatchObject({ code: "IZP", title: null });
	});

	it("list-subjects fails on a missing title with the manifest path", async () => {
		const { root, path } = subject("code = 'IZP'\n[[sections]]\nid='w'\ntitle='W'\n");
		await expect(new Engine({ root }).listSubjects(SEM)).rejects.toThrow(`${path}: missing title`);
	});

	function firstItem(text: string): ReturnType<typeof itemJson> {
		const doc = TomlDocument.parse(text);
		return itemJson(doc, entries(doc, "items")[0] as never, "week", "FILELESS", "a", "1", false);
	}

	it("uses null for an attachment without id or status, and counts only arrays of tables as reviews", () => {
		const base = manifest("", `${item("a")}[[artifacts]]\nwork_item_id='a'\n`);
		expect(firstItem(base).attachments).toEqual([
			{ id: null, path: null, source_url: null, status: null, diagnostic: null, pending_reviews: 0 },
		]);
		expect(firstItem(`${base}reviews = [{state = 'pending'}]\n`).attachments[0]?.pending_reviews).toBe(0);
		expect(firstItem(`${base}[[artifacts.reviews]]\nstate='pending'\n[[artifacts.reviews]]\nstate='acknowledged'\n`).attachments[0]?.pending_reviews).toBe(1);
	});
});

describe("finding 10: writes are complete and fsync errors name the manifest", () => {
	const original = { writeSync: fsCjs.writeSync, fsyncSync: fsCjs.fsyncSync };
	afterEach(() => {
		fsCjs.writeSync = original.writeSync;
		fsCjs.fsyncSync = original.fsyncSync;
		syncBuiltinESMExports();
	});

	/** Makes every `writeSync` accept at most three bytes, as a pipe or a full disk may. */
	function limitWrites(): void {
		fsCjs.writeSync = ((fd: number, buffer: NodeJS.ArrayBufferView, offset?: number, length?: number, position?: number | null) => {
			const start = offset ?? 0;
			const wanted = length ?? buffer.byteLength - start;
			return original.writeSync(fd, buffer, start, Math.min(wanted, 3), position ?? null);
		}) as typeof fsCjs.writeSync;
		syncBuiltinESMExports();
	}

	it("publishNew writes every byte of the manifest", () => {
		limitWrites();
		const path = nodePath.join(makeRoot(), "IZP.toml");
		const doc = TomlDocument.parse(manifest("", item("a")));
		publishNew(path, doc);
		expect(fs.readFileSync(path, "utf8")).toBe(doc.toString());
	});

	it("replaceChecked writes every byte of the manifest", () => {
		const path = nodePath.join(makeRoot(), "IZP.toml");
		fs.writeFileSync(path, "a = 1\n");
		limitWrites();
		const doc = TomlDocument.parse("a = 1\nb = 'a longer value than three bytes'\n");
		replaceChecked(path, Buffer.from("a = 1\n"), doc);
		expect(fs.readFileSync(path, "utf8")).toBe(doc.toString());
	});

	it("createNote writes every byte of the note", () => {
		limitWrites();
		const note = nodePath.join(makeRoot(), "n.md");
		createNote(note, Buffer.from("# a title longer than three bytes\n"));
		expect(fs.readFileSync(note, "utf8")).toBe("# a title longer than three bytes\n");
	});

	it("projection writes every byte of a note", () => {
		const { path } = subject(manifest("", item("a", "path = 'n.md'\n")));
		const folder = nodePath.dirname(path);
		fs.writeFileSync(`${folder}/n.md`, "# n\n");
		limitWrites();
		const { doc } = load(path);
		expect(project(folder, doc).written).toEqual(["n.md"]);
		expect(fs.readFileSync(`${folder}/n.md`, "utf8")).toBe(
			"---\nfpt_id: a\nfpt_subject: IZP\nfpt_kind: item\nfpt_rated: false\nfpt_done: true\nfpt_state: done\n---\n# n\n",
		);
	});

	it("a failing directory fsync is reported against the manifest path", () => {
		const path = nodePath.join(makeRoot(), "IZP.toml");
		let calls = 0;
		fsCjs.fsyncSync = ((fd: number) => {
			calls += 1;
			if (calls === 2) throw new Error("boom");
			original.fsyncSync(fd);
		}) as typeof fsCjs.fsyncSync;
		syncBuiltinESMExports();
		expect(message(() => publishNew(path, TomlDocument.parse("a = 1\n")))).toBe(`${path}: boom`);
	});
});

describe("finding 12: a file named exactly .md is not Markdown", () => {
	it("projection ignores an item whose path is .md (Path::extension is None)", async () => {
		const { root, path } = subject(manifest("", item("a", "path = '.md'\n")));
		const note = `${nodePath.dirname(path)}/.md`;
		fs.writeFileSync(note, "# keep\n");
		const result = await new Engine({ root }).projectNotes(SEM, "IZP");
		expect(result).toEqual({ written: [], unchanged: 0, skipped: [] });
		expect(fs.readFileSync(note, "utf8")).toBe("# keep\n");
	});

	it("still projects ordinary Markdown names", async () => {
		const { root, path } = subject(manifest("", item("a", "path = 'a.MD'\n")));
		fs.writeFileSync(`${nodePath.dirname(path)}/a.MD`, "# a\n");
		expect((await new Engine({ root }).projectNotes(SEM, "IZP")).written).toEqual(["a.MD"]);
	});
});
