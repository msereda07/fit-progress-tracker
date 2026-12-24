// In-process replacement for the Rust CLI's study/local JSON commands.
// Must not import "obsidian": it is unit-tested directly in Node.

import * as fs from "node:fs";
import * as nodePath from "node:path";
import type {
	AddResult,
	AddSectionResult,
	AddSubtaskResult,
	AdoptResult,
	CreateSubjectResult,
	DeleteNodeResult,
	DoneResult,
	ImportEvent,
	ItemKind,
	ListItemsResult,
	ListSectionsResult,
	RateResult,
	RegisterResult,
	RemoveItemResult,
	Subject,
} from "./contract";
import { EngineError, toEngineError } from "./errors";
import { type AdoptRequest, type AdoptRunOptions, type EngineOptions, itemKind, type ItemRef, parseRating, type ProjectNotesResult } from "./types";
import { itemJson, linksJson, moodleSourceId, sectionsJson, subjectJson } from "./json";
import { type AdoptOptions, adopt } from "./storage/adopt";
import { addItem, addSection, addSubtask, rateTarget, setDoneTarget } from "./storage/edit";
import { relativeFile, statuses } from "./storage/discovery";
import { entries, field, newSubject, publishNew } from "./storage/manifest";
import { project } from "./storage/projection";
import { refreshProgress } from "./storage/progress";
import { createNote, discardNote } from "./storage/notes";
import { deleteNodeToLink, removeItemWithChildrenAsLinks } from "./storage/remove";
import { canDownloadAgain, sharedJson } from "./storage/shared";
import { absolute, listSemesters, loadSubject, saveProgress, selectedManifest, semesterDir, subjectManifests } from "./storage/subjects";
import { checkCode, comparePaths, ensureDir, ioError, rustJoin, safePath, slug } from "./storage/workspace";

/** Options of the listing commands. */
export interface ListOptions {
	/**
	 * Write the manifest when its derived progress lines are stale (default, like the Rust CLI). `false` computes
	 * the same progress in memory and never writes, for callers that must not touch a manifest an import holds.
	 */
	persist?: boolean;
	/** The subject's list file, when the caller knows it: finding it by code reads every list of the semester. */
	manifest?: string;
}

export class Engine {
	readonly root: string;
	private readonly onStudyChanged: EngineOptions["onStudyChanged"];

	constructor(options: EngineOptions) {
		this.root = options.root;
		this.onStudyChanged = options.onStudyChanged;
	}

	private async run<T>(command: () => T | Promise<T>): Promise<T> {
		try {
			return await command();
		} catch (error) {
			throw toEngineError(error);
		}
	}

	/**
	 * Write commands are retried once when the manifest changed under them. This is an Engine-level policy for
	 * long-lived callers (a UI action can race a background refresh), not part of the Rust CLI contract; one
	 * retry is deliberate, a second conflict is reported.
	 */
	private async write<T>(command: () => T): Promise<T> {
		try {
			return await this.run(command);
		} catch (error) {
			if (error instanceof EngineError && error.code === "conflict") return await this.run(command);
			throw error;
		}
	}

	listSemesters(): Promise<string[]> {
		return this.run(() => {
			return listSemesters(this.root);
		});
	}

	listSubjects(semester: string): Promise<Subject[]> {
		return this.run(() =>
			subjectManifests(semesterDir(this.root, semester)).map((path) => {
				const { doc } = loadSubject(path);
				const stats = refreshProgress(doc);
				const code = doc.root.str("code");
				if (code === undefined) throw new Error(`${path}: missing code`);
				const title = doc.root.str("title");
				if (title === undefined) throw new Error(`${path}: missing title`);
				return {
					...subjectJson(path, doc),
					code,
					title,
					moodle_source_id: moodleSourceId(doc),
					progress: stats.toJSON(),
				};
			}),
		);
	}

	listSections(semester: string, subject: string, options: ListOptions = {}): Promise<ListSectionsResult> {
		return this.run(() => {
			const path = selectedManifest(this.root, semester, subject);
			const { doc, bytes } = loadSubject(path);
			const stats = options.persist === false ? refreshProgress(doc) : saveProgress(path, doc, bytes);
			return { sections: sectionsJson(doc), progress: stats.toJSON() };
		});
	}

	listItems(semester: string, subject: string, options: ListOptions = {}): Promise<ListItemsResult> {
		return this.run(() => {
			const path = options.manifest ?? selectedManifest(this.root, semester, subject);
			const { doc, bytes } = loadSubject(path);
			const found = statuses(nodePath.dirname(path), doc);
			const roots = entries(doc, "items");
			for (const entry of roots) for (const key of ["section", "kind", "title"]) field(entry, key);
			const stats = options.persist === false ? refreshProgress(doc) : saveProgress(path, doc, bytes);
			const shared = sharedJson(nodePath.dirname(path), doc);
			const numbers = new Map<string, number>();
			const items = roots.map((entry, index) => {
				const section = field(entry, "section");
				const number = (numbers.get(section) ?? 0) + 1;
				numbers.set(section, number);
				return itemJson(doc, entry, section, found.statuses[index] ?? null, field(entry, "id"), String(number), false);
			});
			return {
				subject: subjectJson(path, doc),
				sections: sectionsJson(doc),
				items,
				links: linksJson(doc),
				...(shared === undefined ? {} : { shared }),
				untracked: found.untracked,
				progress: stats.toJSON(),
			};
		});
	}

	createSubject(semester: string, code: string, title: string): Promise<CreateSubjectResult> {
		return this.write(() => {
			const dir = semesterDir(this.root, semester);
			checkCode(code);
			const folderName = `${code}-${slug(title)}`;
			for (const path of subjectManifests(dir)) {
				if (loadSubject(path).doc.root.str("code") === code || nodePath.basename(path) === `${code}.toml`) {
					throw new Error(`subject code already exists: ${code}`);
				}
			}
			const subjectDir = rustJoin(dir, folderName);
			safePath(subjectDir);
			if (fs.existsSync(subjectDir)) throw new Error(`subject path already exists: ${subjectDir}`);
			ensureDir(subjectDir);
			const manifest = rustJoin(subjectDir, `${code}.toml`);
			publishNew(manifest, newSubject(code, title));
			return { manifest: absolute(manifest), folder: absolute(subjectDir) };
		});
	}

	addSection(semester: string, subject: string, title: string): Promise<AddSectionResult> {
		return this.write(() => {
			const path = selectedManifest(this.root, semester, subject);
			const { doc, bytes } = loadSubject(path);
			const id = addSection(doc, title);
			saveProgress(path, doc, bytes);
			return { id, manifest: absolute(path) };
		});
	}

	addItem(semester: string, subject: string, section: string, kind: ItemKind, title: string): Promise<AddResult> {
		return this.write(() => {
			itemKind(kind);
			const path = selectedManifest(this.root, semester, subject);
			const { doc, bytes } = loadSubject(path);
			const filename = kind === "note" ? `${slug(title).toLowerCase()}.md` : undefined;
			const id = addItem(doc, section, kind, title, filename);
			const note = filename === undefined ? undefined : rustJoin(nodePath.dirname(path), filename);
			const initial = Buffer.from(`# ${title}\n`, "utf8");
			if (note !== undefined) createNote(note, initial);
			try {
				saveProgress(path, doc, bytes);
			} catch (error) {
				if (note !== undefined) discardNote(note, initial, error);
				throw error;
			}
			return { id, note: note === undefined ? null : absolute(note), manifest: absolute(path) };
		});
	}

	register(semester: string, subject: string, section: string, title: string, relative: string): Promise<RegisterResult> {
		return this.write(() => {
			const path = selectedManifest(this.root, semester, subject);
			const { doc, bytes } = loadSubject(path);
			const file = relativeFile(nodePath.dirname(path), relative);
			let isFile: boolean;
			try {
				isFile = fs.statSync(file).isFile();
			} catch (error) {
				throw ioError(file, error);
			}
			if (!isFile) throw new Error(`not a regular file: ${file}`);
			if (comparePaths(file, path) === 0) throw new Error("cannot register subject manifest");
			const id = addItem(doc, section, "note", title, relative);
			saveProgress(path, doc, bytes);
			return { id, manifest: absolute(path) };
		});
	}

	async addSubtask(ref: ItemRef & { section: string }, title: string, weight?: number): Promise<AddSubtaskResult> {
		const result = await this.write(() => {
			const path = selectedManifest(this.root, ref.semester, ref.subject);
			const { doc, bytes } = loadSubject(path);
			addSubtask(doc, ref.section, ref.item, title, weight === undefined ? undefined : parseRating(weight));
			const stats = saveProgress(path, doc, bytes);
			return { address: `${ref.item}/${title}`, progress: stats.toJSON(), manifest: absolute(path) };
		});
		await this.publishStudyChange(ref);
		return result;
	}

	async rate(ref: ItemRef, value: number): Promise<RateResult> {
		const result = await this.write(() => {
			const weight = parseRating(value);
			const path = selectedManifest(this.root, ref.semester, ref.subject);
			const { doc, bytes } = loadSubject(path);
			rateTarget(doc, ref.section, ref.item, weight);
			const stats = saveProgress(path, doc, bytes);
			return { item: ref.item, rating: weight, progress: stats.toJSON(), manifest: absolute(path) };
		});
		await this.publishStudyChange(ref);
		return result;
	}

	/** Idempotent: setting the current state again changes nothing. */
	async setDone(ref: ItemRef, done: boolean): Promise<DoneResult> {
		const result = await this.write(() => {
			const path = selectedManifest(this.root, ref.semester, ref.subject);
			const { doc, bytes } = loadSubject(path);
			const state = setDoneTarget(doc, ref.section, ref.item, done);
			const stats = saveProgress(path, doc, bytes);
			return { item: ref.item, done: state, progress: stats.toJSON(), manifest: absolute(path) };
		});
		await this.publishStudyChange(ref);
		return result;
	}

	projectNotes(semester: string, subject: string): Promise<ProjectNotesResult> {
		return this.run(() => {
			const path = selectedManifest(this.root, semester, subject);
			const { doc } = loadSubject(path);
			const report = project(nodePath.dirname(path), doc);
			return {
				written: report.written,
				unchanged: report.unchanged,
				skipped: report.skipped.map(([p, reason]) => ({ path: p, reason })),
			};
		});
	}

	/** Dry-run `adopt`; writes nothing. `code`/`title` preview a folder without a manifest. */
	adoptPlan(semester: string, folder: string, preview: { code?: string; title?: string } = {}): Promise<AdoptResult> {
		return this.adoptEvents({ semester, folder, apply: false, ...preview }, () => {});
	}

	/** `adopt --apply`. Not retried on `conflict`: the plan it was based on is stale, so re-plan instead. */
	adoptApply(request: Omit<AdoptRequest, "apply">): Promise<AdoptResult> {
		return this.adoptEvents({ ...request, apply: true }, () => {});
	}

	/** Streaming, cancellable `adopt` (plan or apply) with scan/index/commit events. */
	adoptEvents(request: AdoptRequest, onEvent: (event: ImportEvent) => void, options: AdoptRunOptions = {}): Promise<AdoptResult> {
		const base = request.apply ? (request.baseSha256 ?? "none") : undefined;
		const body: AdoptOptions = { semester: request.semester, folder: request.folder, apply: request.apply };
		if (base !== undefined) body.baseSha256 = base;
		if (request.code) body.code = request.code;
		if (request.title) body.title = request.title;
		return this.run(() => adopt(this.root, body, { onEvent, signal: options.signal }));
	}

	/** False when deleting this shared item would lose something: an edited file, or one that is not from the server. */
	canDownloadAgain(semester: string, subject: string, itemId: string): Promise<boolean> {
		return this.run(async () => {
			const path = selectedManifest(this.root, semester, subject);
			const item = entries(loadSubject(path).doc, "items").find((t) => t.str("id") === itemId);
			return item === undefined || (await canDownloadAgain(nodePath.dirname(path), item));
		});
	}

	/** Deletes a node on the graph: removes target's files and all descendants, leaving a `link` node. */
	async deleteNode(semester: string, subject: string, targetId: string): Promise<DeleteNodeResult> {
		const result = await this.write(() => {
			const path = selectedManifest(this.root, semester, subject);
			const { doc, bytes } = loadSubject(path);
			const outcome = deleteNodeToLink(nodePath.dirname(path), doc, targetId);
			saveProgress(path, doc, bytes);
			return {
				link_id: outcome.linkId,
				removed_items: outcome.removedItems,
				removed_links: outcome.removedLinks,
				manifest: absolute(path),
			};
		});
		await this.onStudyChanged?.(semester, subject);
		return result;
	}

	/** Removes an item in the Inspector: deletes local files and grandchildren+, replacing itself and first children with links (or removes a link completely). */
	async removeItem(semester: string, subject: string, targetId: string): Promise<RemoveItemResult> {
		const result = await this.write(() => {
			const path = selectedManifest(this.root, semester, subject);
			const { doc, bytes } = loadSubject(path);
			const outcome = removeItemWithChildrenAsLinks(nodePath.dirname(path), doc, targetId);
			saveProgress(path, doc, bytes);
			return {
				removed_items: outcome.removedItems,
				removed_links: outcome.removedLinks,
				created_links: outcome.createdLinks,
				manifest: absolute(path),
			};
		});
		await this.onStudyChanged?.(semester, subject);
		return result;
	}

	private async publishStudyChange(ref: ItemRef): Promise<void> {
		await this.projectNotes(ref.semester, ref.subject);
		await this.onStudyChanged?.(ref.semester, ref.subject);
	}
}

export { EngineError } from "./errors";
export { jsonInt, toJson } from "./serialize";
export type { AdoptRequest, AdoptRunOptions, EngineOptions, ItemRef, ProjectNotesResult } from "./types";
