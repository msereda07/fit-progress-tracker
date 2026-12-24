import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Backend } from "../src/backend";
import type { AdoptResult, Attachment, ImportEvent, Item, ListItemsResult, NoteLinks } from "../src/contract";
import {
	filterLinks,
	importMoreLabel,
	linkCount,
	linksNeedSession,
	activitySubject,
	adoptRows,
	adoptSummary,
	checkCodeTitle,
	countLabel,
	crawlDestination,
	defaultCrawlCode,
	failureLabel,
	finishActivity,
	folderArg,
	importOutcome,
	isActive,
	isSemester,
	manifestCode,
	markCancelling,
	phaseText,
	pickSemester,
	planModel,
	progressFraction,
	reduceEvent,
	savedImportDestination,
	semesterLabel,
	semesterProgress,
	semesterOptions,
	startActivity,
	vaultFolderChoices,
	visibleRows,
} from "../src/views/start-model";
import { FPT_BIN } from "./support";

const BIN = FPT_BIN;

function file(done: number, total: number, title: string, outcome: string, code?: string, message?: string): ImportEvent {
	return { v: 1, event: "file", phase: "files", done, total, source_id: `s${done}`, title, outcome, code, message };
}

describe("semesters and counts", () => {
	it("labels, validates and picks semesters", () => {
		expect(semesterLabel("2026-2027/winter")).toBe("2026\u20132027 / Winter");
		expect(semesterLabel("nonsense")).toBe("nonsense");
		expect(isSemester("2026-2027/summer")).toBe(true);
		expect(isSemester("2026-2028/summer")).toBe(false);
		expect(isSemester("2026-2027/autumn")).toBe(false);
		const options = semesterOptions(["2026-2027/winter", "2025-2026/summer"], "2026-2027/summer");
		expect(options).toEqual(["2025-2026/summer", "2026-2027/summer", "2026-2027/winter"]);
		expect(pickSemester(options, "2025-2026/summer")).toBe("2025-2026/summer");
		expect(pickSemester(options, "")).toBe("2026-2027/winter");
		expect(pickSemester([], "")).toBe("");
	});

	it("sums up the progress of all subjects by weight", () => {
		const of = (completed_weight: number, total_weight: number, unrated_items: number) =>
			({ progress: { completed_weight, total_weight, unrated_items, rated_items: 0, percent: null, bar: "" } });
		expect(semesterProgress([of(1, 2, 0), of(1, 7, 3)])).toBe("22% done, 3 items not rated yet");
		expect(semesterProgress([of(2, 2, 0)])).toBe("100% done");
		expect(semesterProgress([of(0, 0, 1)])).toBe("1 item not rated yet");
		expect(semesterProgress([of(0, 0, 0)])).toBeNull();
	});
});

describe("folder selection", () => {
	it("offers vault folders without the root or hidden folders", () => {
		expect(vaultFolderChoices(["/", "", "b", ".obsidian", "a/.fit-cache", "a", "a/x"])).toEqual(["a", "a/x", "b"]);
	});

	it("turns a vault-relative folder into a --folder argument under the workspace root", () => {
		expect(folderArg("/vault", "/vault", "2026-2027/winter/IAL")).toEqual({ ok: true, folder: "2026-2027/winter/IAL" });
		expect(folderArg("/vault/study", "/vault", "study/2026-2027/winter/IAL")).toEqual({
			ok: true,
			folder: "2026-2027/winter/IAL",
		});
		expect(folderArg("/vault/study", "/vault", "other/IAL")).toMatchObject({ ok: false });
		expect(folderArg("/vault", "/vault", "")).toMatchObject({ ok: false });
		expect(folderArg("", "/vault", "x")).toMatchObject({ ok: false });
	});

	it("validates the missing code and title", () => {
		expect(checkCodeTitle({ code: " ial ", title: " Algoritmy " }, ["code", "title"])).toMatchObject({
			code: "IAL",
			title: "Algoritmy",
			valid: true,
		});
		const bad = checkCodeTitle({ code: "I-AL", title: " " }, ["code", "title"]);
		expect(bad.valid).toBe(false);
		expect(Object.keys(bad.errors).sort()).toEqual(["code", "title"]);
		expect(checkCodeTitle({ code: "", title: "" }, []).valid).toBe(true);
	});

	it("builds the saved-import destination inside the semester", () => {
		expect(savedImportDestination("/w", "2026-2027/winter", " IAL ")).toEqual({
			ok: true,
			destination: join("/w", "2026-2027", "winter", "IAL"),
		});
		expect(savedImportDestination("/w", "2026-2027/winter", "a/b")).toMatchObject({ ok: false });
		expect(savedImportDestination("/w", "2026-2027/winter", "..")).toMatchObject({ ok: false });
		expect(savedImportDestination("/w", "", "IAL")).toMatchObject({ ok: false });
	});

	it("derives crawl subject codes and builds crawl destinations", () => {
		expect(defaultCrawlCode("https://moodle.vut.cz/local/customfrontpage/index.php")).toBe("MOODLE");
		expect(defaultCrawlCode("https://www.fit.vut.cz/study/course/IAL/public/")).toBe("IAL");
		expect(defaultCrawlCode("not-a-url")).toBe("WEB");

		expect(crawlDestination("/w", "2026-2027/winter", "ial", "Algoritmy & Struktury", "https://moodle.vut.cz/")).toEqual({
			ok: true,
			code: "IAL",
			title: "Algoritmy & Struktury",
			destination: join("/w", "2026-2027", "winter", "IAL-Algoritmy-Struktury"),
		});
		expect(crawlDestination("/w", "2026-2027/winter", "", "", "https://www.fit.vut.cz/study/course/ISS/public/")).toEqual({
			ok: true,
			code: "ISS",
			title: null,
			destination: join("/w", "2026-2027", "winter", "ISS"),
		});
		expect(crawlDestination("/w", "2026-2027/winter", "I-AL", "", "https://moodle.vut.cz/")).toMatchObject({ ok: false });
		expect(crawlDestination("", "2026-2027/winter", "IAL", "", "https://moodle.vut.cz/")).toMatchObject({ ok: false });
	});
});

describe("failure wording", () => {
	it("maps CLI codes and stored diagnostics to short reasons", () => {
		expect(failureLabel("denied", "session: denied")).toBe("Access denied");
		expect(failureLabel("expired", "session: expired")).toBe("Session expired");
		expect(failureLabel("login-page", "file: login-page")).toBe("Separate login required");
		expect(failureLabel("total-timeout", "http: total-timeout")).toBe("Request timed out");
		expect(failureLabel(undefined, "Request timed out after 30s")).toBe("Request timed out");
		expect(failureLabel("size-limit", null)).toBe("File too large");
		expect(failureLabel("invalid-pdf", "file: invalid-pdf")).toBe("Invalid pdf");
		expect(failureLabel()).toBe("Failed");
	});
});

describe("activity reducer", () => {
	it("reduces a download stream to progress and outcome rows", () => {
		let a = startActivity("saved-import", activitySubject("IAL", "Algoritmy"));
		expect(a.subject).toBe("IAL\u2013Algoritmy");
		expect(phaseText(a)).toBe("Starting");
		expect(countLabel(a)).toBe("");
		expect(progressFraction(a)).toBeNull();

		const stream: ImportEvent[] = [
			{ v: 1, event: "phase", phase: "files" },
			{ v: 1, event: "count", phase: "files", done: 0, total: 4 },
			file(1, 4, "01.pdf", "downloaded"),
			{ v: 1, event: "count", phase: "files", done: 1, total: 4 },
			file(2, 4, "02.pdf", "unchanged"),
			file(3, 4, "priklady.zip", "failed", "denied", "session: denied"),
			file(4, 4, "cviceni.pdf", "failed", "total-timeout", "http: total-timeout"),
		];
		for (const event of stream) a = reduceEvent(a, event);

		expect(phaseText(a)).toBe("Downloading course files");
		expect(countLabel(a)).toBe("4 of 4 files");
		expect(progressFraction(a)).toBe(1);
		expect(a.failedFiles).toBe(2);
		expect(a.rows.map((r) => [r.label, r.outcome, r.state])).toEqual([
			["01.pdf", "Downloaded", "done"],
			["02.pdf", "Up to date", "done"],
			["priklady.zip", "Access denied", "failed"],
			["cviceni.pdf", "Request timed out", "failed"],
		]);
		expect(visibleRows(a).map((r) => r.label)).toEqual(["02.pdf", "priklady.zip", "cviceni.pdf"]);
		expect(a.rows[3].message).toBe("http: total-timeout");
	});

	it("shows k of n while indexing and resets counts on a new phase", () => {
		let a = startActivity("local-folder", "IAL\u2013Algoritmy");
		a = reduceEvent(a, { v: 1, event: "phase", phase: "scan" });
		expect(phaseText(a)).toBe("Scanning folder");
		a = reduceEvent(a, { v: 1, event: "count", phase: "scan", done: 64, total: null });
		expect(countLabel(a)).toBe("64 files");
		a = reduceEvent(a, { v: 1, event: "phase", phase: "index" });
		expect(a).toMatchObject({ done: 0, total: null });
		a = reduceEvent(a, { v: 1, event: "count", phase: "index", done: 42, total: 64 });
		expect(phaseText(a)).toBe("Indexing existing files");
		expect(countLabel(a)).toBe("42 of 64 files");
		expect(progressFraction(a)).toBeCloseTo(42 / 64);
		a = reduceEvent(a, { v: 1, event: "phase", phase: "commit" });
		expect(phaseText(a)).toBe("Saving progress");
		expect(countLabel(a)).toBe("");
	});

	it("handles cancelling, terminal states and ignores late events", () => {
		let a = reduceEvent(startActivity("local-folder"), { v: 1, event: "count", phase: "index", done: 1, total: 2 });
		expect(isActive(a)).toBe(true);
		a = markCancelling(a);
		expect(a.status).toBe("cancelling");
		expect(phaseText(a)).toBe("Cancelling import\u2026");
		expect(isActive(a)).toBe(true);

		const cancelled = finishActivity(a, "cancelled");
		expect(phaseText(cancelled)).toBe("Import cancelled");
		expect(isActive(cancelled)).toBe(false);
		expect(reduceEvent(cancelled, file(2, 2, "x", "downloaded"))).toBe(cancelled);

		const failed = finishActivity(startActivity("saved-import"), "failed", { error: "boom" });
		expect(phaseText(failed)).toBe("boom");

		const done = finishActivity(a, "done", { summary: "1 section found" });
		expect(progressFraction(done)).toBe(1);
		expect(done.done).toBe(2);
		expect(phaseText(done)).toBe("Folder indexed");
		expect(isActive(null)).toBe(false);
	});
});

const BASE_PLAN: AdoptResult = {
	mode: "plan",
	folder: "/w/2026-2027/winter/IAL-Algoritmy",
	manifest: null,
	base_sha256: null,
	placement: "ok",
	needs: [],
	code: "IAL",
	title: "Algoritmy",
	existing: { items: 0, rated: 0, done: 0 },
	sections: [{ title: "Lectures", new: true }],
	items: [{ path: "Lectures/a.md", title: "a", kind: "note", companions: [] }],
	skipped: [],
};

describe("adopt models", () => {
	it("summarises a plan and blocks apply outside the semester", () => {
		const ok = planModel(BASE_PLAN, "2026-2027/winter");
		expect(ok).toMatchObject({ heading: "Add IAL\u2013Algoritmy", canApply: true, nothingToAdd: false, placementWarning: null });
		expect(ok.lines).toEqual(["1 new item in 1 new section"]);

		const outside = planModel(
			{ ...BASE_PLAN, placement: "outside-semester", suggested_path: "/w/2026-2027/winter/IAL", skipped: [{ path: ".x", reason: "hidden" }] },
			"2026-2027/winter",
		);
		expect(outside.canApply).toBe(false);
		expect(outside.placementWarning).toContain("/w/2026-2027/winter/IAL");
		expect(outside.lines).toContain("1 skipped (hidden or unsupported)");

		const noop = planModel(
			{ ...BASE_PLAN, manifest: "/w/IAL.toml", items: [], sections: [{ title: "Lectures", new: false }], existing: { items: 3, rated: 2, done: 1 } },
			"2026-2027/winter",
		);
		expect(noop.nothingToAdd).toBe(true);
		expect(noop.lines).toContain("3 existing items keep their ratings and completion");

		const needy = planModel({ ...BASE_PLAN, code: null, title: null, needs: ["code", "title"] }, "2026-2027/winter");
		expect(needy).toMatchObject({ heading: "Add folder", needs: ["code", "title"], code: "", title: "" });
	});

	it("builds the rows and summary shown after indexing", () => {
		const result: AdoptResult = {
			...BASE_PLAN,
			mode: "apply",
			manifest: "/w/2026-2027/winter/IAL/IAL.toml",
			existing: { items: 3, rated: 2, done: 1 },
			sections: [
				{ title: "P\u0159edn\u00e1\u0161ky", new: true },
				{ title: "General", new: false },
			],
		};
		expect(adoptRows(result).map((r) => [r.label, r.outcome])).toEqual([
			["IAL.toml", "Progress loaded"],
			["P\u0159edn\u00e1\u0161ky", "Section indexed"],
			["General", "Section found"],
		]);
		expect(adoptSummary(result)).toBe("2 sections found \u00b7 Existing ratings and completion retained");
		expect(adoptSummary({ ...BASE_PLAN })).toBe("1 section found");
		expect(adoptRows({ ...BASE_PLAN, manifest: "/w/IAL.toml" })[0].outcome).toBe("Subject created");
	});
});

function attachment(id: string, status: string, extra: Partial<Attachment> = {}): Attachment {
	return { id, path: null, source_url: null, status, diagnostic: null, pending_reviews: 0, ...extra };
}

function item(title: string, attachments: Attachment[]): Item {
	return {
		id: title,
		address: title,
		number: "1",
		section: "s",
		kind: "note",
		title,
		path: null,
		status: "TRACKED",
		rating: null,
		done: false,
		state: "not done",
		progress: null,
		source_url: null,
		attachments,
		subtasks: [],
	};
}

describe("more: unresolved links", () => {
	const notes: NoteLinks[] = [
		{
			path: "web/Course/index.md",
			title: "Lectures",
			links: [
				{ url: "https://x.org/a.pdf", label: "Slides", kind: "file", origin: "web", status: null, diagnostic: null },
				{ url: "https://moodle.vut.cz/mod/page/view.php?id=1", label: "Rules", kind: "page", origin: "moodle", status: null, diagnostic: null },
			],
		},
		{
			path: "web/Course/other.md",
			title: "Other",
			links: [{ url: "https://x.org/a.pdf", label: "Slides again", kind: "file", origin: "web", status: "failed", diagnostic: "file: http-status" }],
		},
	];

	it("filters by note, label or URL and drops empty notes", () => {
		expect(filterLinks(notes, "  ")).toBe(notes);
		expect(filterLinks(notes, "rules").map((n) => n.links.map((l) => l.label))).toEqual([["Rules"]]);
		expect(filterLinks(notes, "OTHER").map((n) => n.title)).toEqual(["Other"]);
		expect(filterLinks(notes, "x.org").map((n) => n.links.length)).toEqual([1, 1]);
		expect(filterLinks(notes, "nothing")).toEqual([]);
	});

	it("counts distinct links, asks for the Moodle session only for Moodle picks and labels the button", () => {
		expect(linkCount(notes)).toBe(2);
		expect(linksNeedSession(notes, new Set(["https://x.org/a.pdf"]))).toBe(false);
		expect(linksNeedSession(notes, new Set(["https://moodle.vut.cz/mod/page/view.php?id=1"]))).toBe(true);
		expect(importMoreLabel(0)).toBe("Import more");
		expect(importMoreLabel(3)).toBe("Import more (3)");
	});
});

describe("import outcome", () => {
	const progress = { rated_items: 0, unrated_items: 0, completed_weight: 0, total_weight: 0, percent: null, bar: "" };
	const snapshot = (items: Item[]): ListItemsResult => ({
		subject: { code: "IAL", title: "Algoritmy", manifest: "/w/IAL.toml", folder: "/w" },
		sections: [],
		items,
		untracked: [],
		progress,
	});

	it("lists failed attachments and counts ready files", () => {
		const outcome = importOutcome(
			snapshot([
				item("Lectures", [
					attachment("a", "local", { path: "L/01.pdf" }),
					attachment("b", "generated"),
					attachment("c", "failed", { source_url: "https://moodle.vut.cz/pluginfile.php/1/priklady.zip", diagnostic: "session: denied" }),
				]),
				item("Homework", [
					attachment("d", "unavailable", { path: "H/cviceni.pdf" }),
					attachment("e", "ambiguous"),
				]),
			]),
		);
		expect(outcome.headline).toBe("Course imported");
		expect(outcome.readyFiles).toBe(2);
		expect(outcome.attention).toBe("3 files need attention");
		expect(outcome.body).toBe(
			"Notes and 2 files are ready. Failed files keep their source links and can be reviewed individually.",
		);
		expect(outcome.failures.map((f) => [f.name, f.reason, f.sourceUrl !== null])).toEqual([
			["priklady.zip", "Access denied", true],
			["cviceni.pdf", "Not available", false],
			["Homework", "Needs review", false],
		]);
	});

	it("reports a clean import without attention", () => {
		const clean = importOutcome(snapshot([item("A", [attachment("a", "local")])]));
		expect(clean).toMatchObject({ attention: null, body: "Notes and 1 file are ready.", failures: [] });
		expect(importOutcome(null)).toMatchObject({ attention: null, body: "Notes are ready.", readyFiles: 0 });
		const one = importOutcome(snapshot([item("A", [attachment("a", "failed")])]));
		expect(one.attention).toBe("1 file needs attention");
	});

	it("derives the subject code from a manifest path", () => {
		expect(manifestCode("/w/2026-2027/winter/IAL/IAL.toml")).toBe("IAL");
	});
});

describe("event stream from the real CLI", () => {
	let root: string;
	let backend: Backend;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "fit-tracker-start-model-"));
		backend = new Backend({ binary: BIN, root, timeoutMs: 20_000 });
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("reduces real adopt events to a finished indexing activity", async () => {
		const folder = "2026-2027/winter/IAL-Algoritmy";
		for (const rel of ["Lectures/a.md", "Lectures/b.md", "notes.md"]) {
			await mkdir(join(root, folder, rel, ".."), { recursive: true });
			await writeFile(join(root, folder, rel), "# x\n");
		}
		let activity = startActivity("local-folder");
		const phases: string[] = [];
		const run = backend.adoptEvents({ semester: "2026-2027/winter", folder, apply: false }, (event) => {
			if (event.event === "phase") phases.push(event.phase);
			activity = reduceEvent(activity, event);
		});
		const { result } = await run.done;
		activity = finishActivity(activity, "done", { rows: adoptRows(result), summary: adoptSummary(result) });

		expect(phases).toEqual(["scan", "index"]);
		expect(activity.status).toBe("done");
		expect(progressFraction(activity)).toBe(1);
		expect(countLabel(activity)).toBe("3 of 3 files");
		expect(activity.summary).toBe("2 sections found");
		expect(activity.rows.map((r) => r.outcome)).toEqual(["Section indexed", "Section indexed"]);
	});
});
