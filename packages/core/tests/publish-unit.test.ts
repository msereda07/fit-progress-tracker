// Ports of the in-source #[cfg(test)] tests of src/storage/import.rs (2) and src/import/saved.rs (3).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collapseBlankLines } from "../src/import/markdown";
import type { Course, FileReference } from "../src/import/model";
import { readCourseHtml, urlKey } from "../src/import/moodle";
import { artifactLinks, type ImportReport, type MaterialResult, name, publishCourse } from "../src/import/saved";
import { LiveError, newLimits } from "../src/net";
import { sortedKeys } from "../src/shared/text";
import { artifactForUrl, readSized } from "../src/storage/import";
import { entries, load, newSubject, validateMetadata } from "../src/storage/manifest";
import { ensureDir } from "../src/storage/workspace";
import { fixture, reply, runCleanups, Server, session, stage } from "./net-helpers";

afterEach(runCleanups);

/** `std::io::Cursor` over `bytes`. */
function cursor(bytes: string): { read(target: Uint8Array, offset: number, length: number): number } {
	const data = Buffer.from(bytes);
	let at = 0;
	return {
		read(target, offset, length) {
			const n = Math.min(length, data.length - at);
			data.copy(target, offset, at, at + n);
			at += n;
			return n;
		},
	};
}
const error = (f: () => unknown): string => {
	try {
		f();
	} catch (e) {
		return (e as Error).message;
	}
	throw new Error("expected an error");
};

describe("storage::import import_read_tests", () => {
	it("should_refuse_changed_saved_source_without_losing_old_artifact", () => {
		expect(error(() => readSized(cursor("growth"), 3, null))).toBe("saved-source-changed");
		expect(error(() => readSized(cursor("short"), 20, null))).toBe("saved-source-changed");
	});
	it("should_use_observed_saved_size_without_live_file_cap", () => {
		expect(readSized(cursor("known"), 5, null).toString()).toBe("known");
		expect(error(() => readSized(cursor("known"), 5, 4))).toBe("material-size-limit");
	});
});

const COURSE = "https://moodle.vut.cz/course/view.php?id=302503";
const pdf = (body: string) => reply(200, "Content-Type: application/pdf\r\n", body, true);
const denied = () => reply(403, "", "denied", true);
const DIR = "Přednášky/Prezentace k přednáškám";

async function download(s: ReturnType<typeof session>, r: FileReference, st: ReturnType<typeof stage>): Promise<MaterialResult> {
	let staged: MaterialResult["staged"];
	try {
		staged = await s.download({ source: r.source, ownerId: r.owner_id, label: r.label }, st, newLimits(1, 1n));
	} catch (e) {
		if (!(e instanceof LiveError)) throw e;
		staged = e;
	}
	return { reference: r, staged };
}
const isFile = (p: string): boolean => fs.existsSync(p) && fs.statSync(p).isFile();

describe("import::saved tests", () => {
	it("should_store_a_file_linked_by_folder_entry_and_description_once", async () => {
		const [slides, older, same] = ["%PDF-1.4\nslides", "%PDF-1.4\nolder", "%PDF-1.4\nsame"];
		const replies = [pdf(slides), denied(), pdf(older), denied()];
		for (let n = 0; n < 3; n++) replies.push(pdf(slides), denied(), pdf(slides), denied(), pdf(same), denied(), pdf(same), denied());
		const server = await Server.start(replies);
		const course = readCourseHtml(fixture("ial-course.html"), COURSE, null);
		const owner = course.sections.flatMap((s) => s.activities).find((a) => a.source.id.endsWith(":cm:712821"))?.source.id as string;
		const file = (p: string): FileReference => ({
			source: { id: `${owner}:file:${p}`, url: server.url(`/pluginfile.php/1372005/mod_folder/${p}`).href },
			owner_id: owner,
			label: "pdf",
		});
		const content = file("content/0/01_Uvod.pdf?forcedownload=1");
		const intro = file("intro/01_Uvod.pdf");
		const c203 = file("content/0/c203/a.pdf");
		const c206 = file("content/0/c206/a.pdf");
		const withFiles = (files: FileReference[]): Course => {
			const c = structuredClone(course);
			for (const a of c.sections.flatMap((s) => s.activities)) if (a.source.id === owner) a.files = structuredClone(files);
			return c;
		};
		const s = session(server);
		const st = stage();
		const out = path.join(st.root, "subject");
		const publish = async (files: FileReference[]): Promise<ImportReport> => {
			const materials: MaterialResult[] = [];
			for (const r of files) materials.push(await download(s, r, st));
			return publishCourse(withFiles(files), out, { kind: "live", results: materials });
		};

		// An earlier import stored the description link as a second copy (here: other bytes).
		const first = await publish([content, intro]);
		expect(isFile(path.join(out, `${DIR}/01_Uvod-2.pdf`))).toBe(true);

		// Identical bytes under one name are one file: the copy goes, links point to the first.
		await publish([content, intro, c203, c206]);
		const { doc } = load(first.manifest);
		expect(fs.existsSync(path.join(out, `${DIR}/01_Uvod-2.pdf`))).toBe(false);
		expect(fs.readFileSync(path.join(out, `${DIR}/01_Uvod.pdf`)).toString()).toBe(slides);
		const mine = entries(doc, "artifacts")
			.filter((t) => t.str("owner_source_id") === owner)
			.map((t) => t.str("path"))
			.filter((p): p is string => p !== undefined);
		expect(mine.filter((p) => p.endsWith("01_Uvod.pdf") || p.endsWith("01_Uvod-2.pdf")).length, JSON.stringify(mine)).toBe(1);
		const links = artifactLinks(out, doc, null);
		expect(links.get(urlKey(intro.source.url))).toBe(`${DIR}/01_Uvod.pdf`);
		expect(entries(doc, "items").some((t) => t.str("path")?.endsWith("01_Uvod-2.pdf") ?? false)).toBe(false);
		// Two entries of one folder stay two files even when identical.
		expect(isFile(path.join(out, `${DIR}/c203/a.pdf`))).toBe(true);
		expect(isFile(path.join(out, `${DIR}/c206/a.pdf`))).toBe(true);

		// Importing the same again changes nothing.
		const before = fs.readFileSync(first.manifest);
		await publish([content, intro, c203, c206]);
		expect(fs.readFileSync(first.manifest).equals(before)).toBe(true);
	});

	it("should_keep_a_duplicate_copy_that_has_progress", async () => {
		const server = await Server.start([
			pdf("%PDF-1.4\nslides"),
			denied(),
			pdf("%PDF-1.4\nolder"),
			denied(),
			pdf("%PDF-1.4\nslides"),
			denied(),
			pdf("%PDF-1.4\nslides"),
			denied(),
		]);
		const c = readCourseHtml(fixture("ial-course.html"), COURSE, null);
		const activity = c.sections.flatMap((s) => s.activities).find((a) => a.source.id.endsWith(":cm:712821"));
		if (activity === undefined) throw new Error("fixture activity missing");
		const owner = activity.source.id;
		const file = (p: string): FileReference => ({
			source: { id: `${owner}:file:${p}`, url: server.url(`/pluginfile.php/1372005/mod_folder/${p}`).href },
			owner_id: owner,
			label: "pdf",
		});
		activity.files = [file("content/0/01_Uvod.pdf"), file("intro/01_Uvod.pdf")];
		const s = session(server);
		const st = stage();
		const out = path.join(st.root, "subject");
		const activityFiles = (course: Course): FileReference[] =>
			course.sections.flatMap((x) => x.activities.flatMap((a) => a.files)).filter((f) => f.source.url.startsWith("http://127.0.0.1"));
		const publish = async (): Promise<ImportReport> => {
			const materials: MaterialResult[] = [];
			for (const r of activityFiles(c)) materials.push(await download(s, structuredClone(r), st));
			return publishCourse(c, out, { kind: "live", results: materials });
		};
		const first = await publish();
		const text = fs.readFileSync(first.manifest, "utf8");
		const copy = text.split("[[items]]").find((t) => t.includes("01_Uvod-2.pdf")) as string;
		const rated = copy.replace('kind = "file"', 'kind = "file"\nrating = 3');
		fs.writeFileSync(first.manifest, text.replaceAll(copy, rated));
		await publish();
		expect(isFile(path.join(out, `${DIR}/01_Uvod.pdf`))).toBe(true);
		expect(isFile(path.join(out, `${DIR}/01_Uvod-2.pdf`))).toBe(true);
		expect(fs.readFileSync(first.manifest, "utf8")).toContain("rating = 3");
	});

	it("should_publish_verified_source_not_equal_named_user_file_and_preserve_versions", async () => {
		const body = "%PDF-1.4\nfirst";
		const server = await Server.start([pdf(body), denied(), pdf(body), denied(), pdf("%PDF-1.4\nsecond"), denied()]);
		const url = server.url("/manual.pdf").href;
		const html = fixture("ial-course.html").replaceAll("<p>Rozdělení studentů do místností.</p>", `<a href='${url}'>manual</a>`);
		const c = readCourseHtml(html, COURSE, null);
		const reference = sortedKeys(c.direct_files).flatMap((k) => c.direct_files.get(k) ?? [])[0] as FileReference;
		const s = session(server);
		const st = stage();
		const out = path.join(st.root, "subject");
		ensureDir(path.join(out, "Organizace zkoušek"));
		fs.writeFileSync(path.join(out, "Organizace zkoušek/manual.pdf"), "mine");
		const first = await publishCourse(c, out, { kind: "live", results: [await download(s, structuredClone(reference), st)] });
		let { doc } = load(first.manifest);
		const artifactPath = artifactForUrl(doc, c.source.id, url)?.str("path") as string;
		expect(artifactPath).toBe("Organizace zkoušek/manual-2.pdf");
		expect(fs.readFileSync(path.join(out, "Organizace zkoušek/manual.pdf"), "utf8")).toBe("mine");
		fs.writeFileSync(path.join(out, first.root_note as string), "my annotations");
		const before = fs.readFileSync(first.manifest);
		await publishCourse(c, out, { kind: "live", results: [await download(s, structuredClone(reference), st)] });
		expect(fs.readFileSync(first.manifest).equals(before)).toBe(true);
		expect(fs.readFileSync(path.join(out, first.root_note as string), "utf8")).toBe("my annotations");
		const changed = await publishCourse(c, out, { kind: "live", results: [await download(s, structuredClone(reference), st)] });
		({ doc } = load(changed.manifest));
		const current = artifactForUrl(doc, c.source.id, url)?.str("path");
		expect(current).not.toBe(artifactPath);
		expect(fs.readFileSync(path.join(out, artifactPath), "utf8")).toBe(body);
		expect(fs.readFileSync(path.join(out, changed.root_note as string), "utf8")).toContain("manual-2-2.pdf");
	});
});

describe("section parents", () => {
	it("accepts nested page-sections and rejects an unknown parent, a cycle and a non-string found_in", () => {
		const subject = fs.mkdtempSync(path.join(os.tmpdir(), "fpt-parents-"));
		const doc = (rows: [string, Record<string, string>][]) => {
			const d = newSubject("IAL", "Algoritmy");
			for (const [id, extra] of rows) d.pushTable(d.root, "sections", [["id", id], ["title", id], ...Object.entries(extra)]);
			return d;
		};
		expect(() => validateMetadata(subject, doc([["s", {}], ["p1", { parent: "s", found_in: "IAL.md" }], ["p2", { parent: "p1" }]]))).not.toThrow();
		expect(() => validateMetadata(subject, doc([["p1", { parent: "gone" }]]))).toThrow("unknown parent");
		expect(() => validateMetadata(subject, doc([["a", { parent: "b" }], ["b", { parent: "a" }]]))).toThrow("parent cycle");
		expect(() => validateMetadata(subject, doc([["a", { parent: "a" }]]))).toThrow("parent cycle");
		expect(() => validateMetadata(subject, doc([["a", { found_in: "../outside.md" }]]))).toThrow();
	});
});

describe("collapseBlankLines", () => {
	it("keeps at most one empty line, leaves hard-break lines and fenced code alone", () => {
		expect(collapseBlankLines("a\n\n\n\nb\n\n\nc")).toBe("a\n\nb\n\nc");
		expect(collapseBlankLines("a  \n  \n\n\nb")).toBe("a  \n  \n\nb");
		expect(collapseBlankLines("x\n\n\n```c\nint a;\n\n\n\nint b;\n```\n\n\ny")).toBe("x\n\n```c\nint a;\n\n\n\nint b;\n```\n\ny");
		expect(collapseBlankLines("~~~~\n```\n\n\n~~~~\n\n\nz")).toBe("~~~~\n```\n\n\n~~~~\n\nz");
	});
});

describe("name", () => {
	it("turns path separators into one dash and drops other unsafe characters", () => {
		expect(name('Stránka kursu "ISS" - 2026/27', "page")).toBe("Stránka kursu ISS - 2026-27");
		expect(name("a\\b|c//d", "page")).toBe("a-b-c-d");
		expect(name("Kapitola 1: Úvod?", "page")).toBe("Kapitola 1 Úvod");
		expect(name("<>*", "page")).toBe("page");
	});
});
