import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Backend, BackendError } from "../src/backend";
import {
	addSubtaskMutation,
	applyMutation,
	clampRating,
	DEFAULT_RATING,
	describeError,
	doneMutation,
	EMPTY_HINT,
	localUpdateModel,
	panelModel,
	rateMutation,
	relativeTime,
	removeItemMutation,
	semesterLabel,
	vaultRelativePath,
	type InspectorBackend,
	type InspectorSnapshot,
	type ItemSelection,
	type LinkSelection,
} from "../src/views/inspector-model";
import { remoteUrl, withRemote } from "../src/shared-model";
import { FPT_BIN } from "./support";

const BIN = FPT_BIN;
const SEMESTER = "2026-2027/winter";
const NOW = new Date(2026, 9, 8, 12, 0, 0);

describe("inspector model against a real list-items snapshot", () => {
	let root: string;
	let backend: Backend;
	let snapshot: InspectorSnapshot;
	let withSubtasks: ItemSelection;
	let unratedSel: ItemSelection;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "fit-tracker-inspector-"));
		backend = new Backend({ binary: BIN, root, timeoutMs: 20_000 });
		await backend.createSubject(SEMESTER, "IAL", "Algoritmy");
		const section = await backend.addSection(SEMESTER, "IAL", "Prednasky");
		const first = await backend.addItem(SEMESTER, "IAL", section.id, "note", "ADT seznamy");
		const second = await backend.addItem(SEMESTER, "IAL", section.id, "task", "Samostudium");
		const ref = { semester: SEMESTER, subject: "IAL", section: section.id, item: first.id };
		await backend.addSubtask(ref, "Spec", 2);
		await backend.addSubtask(ref, "Impl", 3);
		await backend.addSubtask(ref, "Practice");
		await backend.rate(ref, 7);
		await backend.setDone({ ...ref, item: "1.1" }, true);
		snapshot = await backend.listItems(SEMESTER, "IAL");
		withSubtasks = { semester: SEMESTER, subject: "IAL", section: section.id, address: first.id };
		unratedSel = { semester: SEMESTER, subject: "IAL", section: section.id, address: second.id };
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("maps rating, subtask counts and rated progress to the backend numbers", () => {
		const model = panelModel(snapshot, withSubtasks, NOW);
		if (model.state !== "item") throw new Error(`unexpected state ${model.state}`);
		const backendItem = snapshot.items[0];
		const { item, summary } = model;

		expect(item.title).toBe("ADT seznamy");
		expect(item.breadcrumb).toBe("Selected item / Prednasky");
		expect(item.unrated).toBe(false);
		expect(item.rating).toBe(7);
		expect(item.slider).toMatchObject({ min: 1, max: 10, value: 7 });
		expect(item.slider.fill).toBeCloseTo(6 / 9);
		expect(item.ratingLabel).toBe("7 / 10");
		expect(item.doneLocked).toBe(true);

		const doneSubtasks = backendItem.subtasks.filter((s) => s.done).length;
		expect(item.subtasks.map((s) => s.title)).toEqual(["Spec", "Impl", "Practice"]);
		expect(item.subtaskCounts).toEqual({ complete: doneSubtasks, total: 3, label: `${doneSubtasks} of 3 complete` });
		expect(doneSubtasks).toBe(1);
		expect(backendItem.progress?.percent).not.toBeNull();
		expect(item.ratedSubtaskProgress?.percent).toBe(backendItem.progress?.percent);
		expect(item.ratedSubtaskProgress?.label).toBe(`Rated subtask progress: ${backendItem.progress?.percent}%`);
		expect(item.subtasks[2]).toMatchObject({ rating: null, ratingLabel: "Unrated", done: false });

		expect(summary.code).toBe("IAL");
		expect(summary.title).toBe("Algoritmy");
		expect(summary.semesterLabel).toBe("2026\u20132027 / Winter");
		expect(summary.manifestName).toBe("IAL.toml");
		expect(summary.percent).toBe(snapshot.progress.percent);
		expect(summary.percentLabel).toBe(`${snapshot.progress.percent}%`);
		expect(snapshot.progress.unrated_items).toBeGreaterThan(0);
		expect(summary.unratedNote).toBe(
			`${snapshot.progress.unrated_items} unrated contributor${snapshot.progress.unrated_items === 1 ? "" : "s"} excluded`,
		);
	});

	it("shows an unrated item distinctly, with no subtask section data", () => {
		const model = panelModel(snapshot, unratedSel, NOW);
		if (model.state !== "item") throw new Error(`unexpected state ${model.state}`);
		expect(model.item).toMatchObject({
			unrated: true,
			rating: null,
			ratingLabel: "Unrated",
			done: false,
			doneLocked: false,
			ratedSubtaskProgress: null,
			subtaskCounts: { complete: 0, total: 0, label: "0 of 0 complete" },
		});
		expect(model.item.slider.value).toBe(DEFAULT_RATING);
		expect(model.item.actions).toEqual({ notePath: model.item.actions.notePath, pdfPath: null, moodleUrl: null });
	});

	it("puts the slider of an unrated item where its pages suggest, and never moves a rating", () => {
		const item = (selection: ItemSelection, pages: number) => {
			const model = panelModel(snapshot, selection, NOW, () => pages);
			if (model.state !== "item") throw new Error(`unexpected state ${model.state}`);
			return model.item;
		};
		expect(item(unratedSel, 100)).toMatchObject({ unrated: true, rating: null, pagesLabel: "100 pages, about 7/10", slider: { value: 7 } });
		expect(item(withSubtasks, 1)).toMatchObject({ rating: 7, pagesLabel: "1 page", slider: { value: 7 } });
	});

	it("reports missing files, recovery eligibility and pending reviews from backend facts", () => {
		const item = { ...snapshot.items[0], status: "MISSING", source_url: "https://moodle.vut.cz/mod/page/view.php?id=1",
			attachments: [{ id: "a", path: null, source_url: null, status: "failed", diagnostic: "unavailable", pending_reviews: 2 }] };
		const model = panelModel({ ...snapshot, items: [item] }, withSubtasks, NOW);
		if (model.state !== "item") throw new Error("Expected selected item");
		expect(model.item.attention).toEqual({
			missing: true, recoveryAvailable: true, pendingReviews: 2, failedAttachments: 1,
		});
		const recovered = panelModel({ ...snapshot, items: [{ ...item, status: "TRACKED", attachments: [] }] }, withSubtasks, NOW);
		if (recovered.state !== "item") throw new Error("Expected recovered item");
		expect(recovered.item.attention).toEqual({
			missing: false, recoveryAvailable: false, pendingReviews: 0, failedAttachments: 0,
		});
	});

	it("slider change produces the exact rate call args, then a fresh list-items read", async () => {
		const model = panelModel(snapshot, withSubtasks, NOW);
		if (model.state !== "item") throw new Error("expected item");
		const rate = vi.fn().mockResolvedValue({});
		const listItems = vi.fn().mockResolvedValue(snapshot);
		const fake = { rate, listItems, setDone: vi.fn(), addSubtask: vi.fn() } as unknown as InspectorBackend;

		const result = await applyMutation(fake, withSubtasks, rateMutation(model.item.ref, 9));

		expect(rate).toHaveBeenCalledTimes(1);
		expect(rate).toHaveBeenCalledWith(
			{ semester: SEMESTER, subject: "IAL", section: withSubtasks.section, item: "manual-1" },
			9,
		);
		expect(listItems).toHaveBeenCalledWith(SEMESTER, "IAL");
		expect(rate.mock.invocationCallOrder[0]).toBeLessThan(listItems.mock.invocationCallOrder[0]);
		expect(result).toBe(snapshot);
	});

	it("clamps slider values to integers 1..10", () => {
		expect(clampRating(0)).toBe(1);
		expect(clampRating(11)).toBe(10);
		expect(clampRating(6.6)).toBe(7);
		const ref = { semester: SEMESTER, subject: "IAL", section: "s", item: "manual-1" };
		expect(rateMutation(ref, 12)).toEqual({ kind: "rate", ref, rating: 10 });
	});

	it("rate, done and add-subtask round-trip through the real CLI and re-read", async () => {
		const model = panelModel(snapshot, unratedSel, NOW);
		if (model.state !== "item") throw new Error("expected item");
		const { ref } = model.item;

		let next = await applyMutation(backend, unratedSel, rateMutation(ref, 4));
		let after = panelModel(next, unratedSel, NOW);
		if (after.state !== "item") throw new Error("expected item");
		expect(after.item).toMatchObject({ unrated: false, rating: 4, ratingLabel: "4 / 10" });
		expect(after.item.slider.value).toBe(4);

		next = await applyMutation(backend, unratedSel, doneMutation(ref, true));
		after = panelModel(next, unratedSel, NOW);
		if (after.state !== "item") throw new Error("expected item");
		expect(after.item.done).toBe(true);

		const blank = addSubtaskMutation(ref, "   ");
		expect(blank).toBeNull();
		const add = addSubtaskMutation(ref, " Review ");
		expect(add).toEqual({ kind: "addSubtask", ref, title: "Review" });
		next = await applyMutation(backend, unratedSel, add!);
		after = panelModel(next, unratedSel, NOW);
		if (after.state !== "item") throw new Error("expected item");
		expect(after.item.subtasks.map((s) => s.title)).toEqual(["Review"]);
		expect(after.item.doneLocked).toBe(true);

		const sub = after.item.subtasks[0];
		next = await applyMutation(backend, unratedSel, doneMutation(sub.ref, true));
		after = panelModel(next, unratedSel, NOW);
		if (after.state !== "item") throw new Error("expected item");
		expect(after.item.subtaskCounts).toMatchObject({ complete: 1, total: 1 });
		expect(after.item.subtasks[0].done).toBe(true);
	});

	it("reports a backend failure from the CLI as an inline error model", async () => {
		const bad = { semester: SEMESTER, subject: "IAL", section: "nope", item: "manual-404" };
		const error = await applyMutation(backend, unratedSel, rateMutation(bad, 3)).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(BackendError);
		expect(describeError(error)).toMatchObject({ code: "failed", title: "Failed" });
	});

	it("handles empty, missing and gray link selections (including promotion and removal)", () => {
		expect(panelModel(null, null, NOW)).toEqual({ state: "empty", summary: null, message: EMPTY_HINT });
		const gone = panelModel(snapshot, { ...withSubtasks, address: "manual-99" }, NOW);
		expect(gone.state).toBe("missing");

		const snapWithLink: InspectorSnapshot = {
			...snapshot,
			links: [
				{
					id: "link-1",
					url: "https://example.org/slides.pdf",
					title: "External Slides",
					type: "doc",
					parent: "manual-1",
					reason: "url_whitelist",
				},
			],
		};
		const linkSel: LinkSelection = {
			kind: "link",
			semester: SEMESTER,
			subject: "IAL",
			linkId: "link-1",
			url: "https://example.org/slides.pdf",
		};
		const linked = panelModel(snapWithLink, linkSel, NOW);
		expect(linked.state).toBe("link");
		if (linked.state === "link") {
			expect(linked.link).toMatchObject({
				linkId: "link-1",
				title: "External Slides",
				url: "https://example.org/slides.pdf",
				type: "doc",
				icon: "file-text",
				reason: "url_whitelist",
				reasonLabel: "Outside allowed URLs",
			});
		}
		// Once removed from manifest links and not promoted, shows missing.
		const removed = panelModel(snapshot, linkSel, NOW);
		expect(removed.state).toBe("missing");
		// Once promoted to an imported item with matching source_url, shows item.
		const promotedSnap: InspectorSnapshot = {
			...snapshot,
			items: [{ ...snapshot.items[0], source_url: "https://example.org/slides.pdf" }],
		};
		const promoted = panelModel(promotedSnap, linkSel, NOW);
		expect(promoted.state).toBe("item");
	});

	it("shows a file that is only on Nextcloud with its size, in its folder too, and as an item once it is here", () => {
		const local = { ...snapshot, items: [{ ...snapshot.items[0]!, path: "exams/a.pdf", source_url: null }] };
		const remote = withRemote({ ...local, items: [] }, "IAL", "/w", [{ path: "exams/a.pdf", size: 2e6 }, { path: "exams/b.pdf", size: 1e6 }]);
		const url = remoteUrl("exams/a.pdf");
		const selection: LinkSelection = { kind: "link", semester: SEMESTER, subject: "IAL/Nextcloud", linkId: url, url };
		expect(panelModel(remote, selection, NOW)).toMatchObject({
			state: "link", link: { title: "a.pdf", reasonLabel: "On Nextcloud, not downloaded", remote: { path: "exams/a.pdf", sizeLabel: "2 MB" } },
		});
		const section = remote.sections.at(-1)!.id;
		expect(panelModel(remote, { kind: "folder", semester: SEMESTER, subject: "IAL/Nextcloud", section }, NOW)).toMatchObject({
			state: "folder", folder: { remote: { paths: ["exams/a.pdf", "exams/b.pdf"], sizeLabel: "3 MB" } },
		});
		expect(panelModel(local, selection, NOW).state).toBe("item");
	});

	it("removeItemMutation calls backend.removeItem then re-reads list-items", async () => {
		const removeItem = vi.fn().mockResolvedValue({ removed_items: ["manual-1"], removed_links: [], created_links: [] });
		const listItems = vi.fn().mockResolvedValue(snapshot);
		const fake = { rate: vi.fn(), setDone: vi.fn(), addSubtask: vi.fn(), removeItem, listItems } as unknown as InspectorBackend;
		const result = await applyMutation(fake, withSubtasks, removeItemMutation("manual-1"));
		expect(removeItem).toHaveBeenCalledWith(SEMESTER, "IAL", "manual-1");
		expect(listItems).toHaveBeenCalledWith(SEMESTER, "IAL");
		expect(result).toBe(snapshot);
	});
});

describe("formatting helpers", () => {
	it("formats the local update time relative to now", () => {
		expect(relativeTime(new Date(2026, 9, 8, 10, 42).toISOString(), NOW)).toBe("Today, 10:42");
		expect(relativeTime(new Date(2026, 9, 7, 23, 5).toISOString(), NOW)).toBe("Yesterday");
		expect(relativeTime(new Date(2026, 9, 3, 18, 21).toISOString(), NOW)).toBe("03 Oct, 18:21");
		expect(relativeTime(new Date(2025, 11, 24, 9, 0).toISOString(), NOW)).toBe("24 Dec 2025");
		expect(relativeTime("not a date", NOW)).toBe("not a date");
	});

	it("keeps never imported and not checked distinct", () => {
		const iso = new Date(2026, 9, 8, 10, 42).toISOString();
		expect(localUpdateModel(iso, NOW)).toEqual({ kind: "time", label: "Local update: Today, 10:42" });
		expect(localUpdateModel(null, NOW)).toEqual({ kind: "never", label: "Local update: Never imported" });
		expect(localUpdateModel(undefined, NOW)).toEqual({ kind: "unknown", label: "Local update: Not checked" });
	});

	it("labels semesters", () => {
		expect(semesterLabel("2026-2027/winter")).toBe("2026\u20132027 / Winter");
	});

	it("describes conflicts so the user knows nothing was saved", () => {
		const model = describeError(new BackendError("conflict", "manifest changed on disk", "rate"));
		expect(model).toMatchObject({ code: "conflict", title: "Conflict" });
		expect(model.message).toContain("manifest changed on disk");
	});

	it("resolves vault-relative paths and rejects files outside the vault", () => {
		expect(vaultRelativePath("/vault", "/vault/2026-2027/winter/IAL-Algoritmy", "adt.md")).toBe(
			"2026-2027/winter/IAL-Algoritmy/adt.md",
		);
		expect(vaultRelativePath("/vault", "/elsewhere/IAL", "adt.md")).toBeNull();
	});
});
