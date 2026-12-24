// What the study graph knows about each subject: its list and the unfetched links of its notes. A list is read again
// only when its file changed, and `links` (a CLI process) runs again only when the subject's files or links changed.
// Must not import "obsidian": it is unit-tested directly in Node.

import * as fs from "node:fs";
import { separateDir, sharedAddress, sharedCode, sharedManifest } from "../../../packages/core/src/storage/shared";
import { semesterDir, subjectManifests } from "../../../packages/core/src/storage/subjects";
import type { Backend } from "../backend";
import type { ListItemsResult, NoteLinks, Subject } from "../contract";
import { withSharedLists } from "../shared-model";

/** A subject, or its shared list, on the map. */
export interface MapSubject {
	semester: string;
	/** A code (`ISS`), or `ISS/Nextcloud` for that subject's shared materials. */
	subject: string;
}

export const sameSubject = (a: MapSubject, b: MapSubject): boolean => a.semester === b.semester && a.subject === b.subject;

/** The subjects shown together on one map. */
export interface MapScope {
	label: string;
	/** The legend offers every subject of these semesters. */
	semesters: string[];
	subjects: MapSubject[];
}

/** The map of a saved view state, or null when the state is not one of a map. */
export function parseMapScope(state: unknown): MapScope | null {
	if (typeof state !== "object" || state === null) return null;
	const { label, semesters, subjects } = state as Record<string, unknown>;
	if (!Array.isArray(semesters) || !Array.isArray(subjects)) return null;
	const names = semesters.filter((s): s is string => typeof s === "string" && s !== "");
	if (names.length === 0) return null;
	return {
		label: typeof label === "string" ? label : names[0]!,
		semesters: names,
		subjects: subjects.flatMap((entry: unknown) => {
			const { semester, subject } = (entry ?? {}) as Partial<MapSubject>;
			return typeof semester === "string" && typeof subject === "string" ? [{ semester, subject }] : [];
		}),
	};
}

export interface ListedSubject extends MapSubject {
	/** "ISS - Signals and Systems" */
	label: string;
	manifest: string;
	/** Palette slot: the same whichever subjects are on the map. */
	color: number;
}

export interface SubjectData extends MapSubject {
	data: ListItemsResult;
	links: readonly NoteLinks[];
	/** False until `links` ran for the first time. */
	linked: boolean;
	/** Set when the list cannot be read now; `data` is then what it was before. */
	error?: unknown;
}

type Reader = Pick<Backend, "root" | "listSubjects" | "listItems" | "links"> & Partial<Pick<Backend, "separateCodes">>;

const keyOf = ({ semester, subject }: MapSubject): string => `${semester}/${subject}`;

/** Changes with every write of the file; null when there is no such file. */
function fileStamp(path: string): string | null {
	try {
		const { mtimeMs, size, ino } = fs.statSync(path);
		return `${path}:${mtimeMs}:${size}:${ino}`;
	} catch {
		return null;
	}
}

/** What the answer of `links` depends on. Rating an item or marking it done is not part of it. */
function linksKey(data: ListItemsResult): string {
	return JSON.stringify([
		data.subject.last_local_update ?? null,
		data.items.map((item) => [item.path, item.source_url, item.attachments.map((a) => [a.path, a.source_url, a.status])]),
		(data.links ?? []).map((link) => link.url),
	]);
}

/** One instance serves all graph views of the plugin, so closing and opening a graph starts no work again. */
export class SubjectStore {
	private readonly semesters = new Map<string, { folders: string; subjects: readonly Subject[] }>();
	private readonly lists = new Map<string, { stamp: string; entry: SubjectData }>();
	private readonly runs = new Map<string, { key: string; notes: Promise<readonly NoteLinks[] | null> }>();

	/** Subjects of a semester, listed again only when a subject was added or removed. */
	private async subjects(backend: Reader, semester: string): Promise<readonly Subject[]> {
		let folders: string | null;
		try {
			folders = subjectManifests(semesterDir(backend.root, semester)).join("\n");
		} catch {
			folders = null; // listSubjects says why
		}
		const known = this.semesters.get(semester);
		if (known !== undefined && known.folders === folders) return known.subjects;
		const subjects = await backend.listSubjects(semester);
		if (folders !== null) this.semesters.set(semester, { folders, subjects });
		return subjects;
	}

	/** Every subject of `semesters`, each followed by its shared list when it has one, then lists without a subject. */
	async listed(backend: Reader, semesters: readonly string[]): Promise<ListedSubject[]> {
		const found: ListedSubject[] = [];
		for (const semester of semesters) {
			const subjects = await this.subjects(backend, semester);
			const manifests = new Map(subjects.map((s) => [s.code, s.manifest]));
			for (const { code, label } of withSharedLists(subjects)) {
				const owner = sharedCode(code);
				const manifest = manifests.get(owner ?? code)!;
				found.push({ semester, subject: code, label, manifest: owner === null ? manifest : (sharedManifest(manifest) ?? ""), color: 0 });
			}
			for (const code of backend.separateCodes?.() ?? []) {
				if (manifests.has(code)) continue;
				found.push({ semester, subject: sharedAddress(code), label: `${code} - Shared materials`, manifest: `${separateDir(backend.root, code)}/${code}.toml`, color: 0 });
			}
		}
		// Subjects come first, so the first shared list to appear does not repaint them.
		const byKind = [...found.filter((s) => sharedCode(s.subject) === null), ...found.filter((s) => sharedCode(s.subject) !== null)];
		byKind.forEach((entry, i) => { entry.color = i; });
		return found;
	}

	/** The subject's list; the same object as before when the file did not change. A list that broke is shown as it was. */
	async read(backend: Reader, subject: MapSubject, manifest: string | undefined): Promise<SubjectData> {
		const key = keyOf(subject);
		// Taken before reading: a write in between then only means one more read.
		const stamp = manifest === undefined ? null : fileStamp(manifest);
		const known = this.lists.get(key);
		if (stamp !== null && known?.stamp === stamp) return known.entry;
		try {
			const data = stamp === null
				? await backend.listItems(subject.semester, subject.subject)
				: await backend.listItems(subject.semester, subject.subject, manifest);
			const entry: SubjectData = {
				semester: subject.semester,
				subject: subject.subject,
				data,
				links: known?.entry.links ?? [],
				linked: known?.entry.linked ?? false,
			};
			if (stamp === null) this.lists.delete(key);
			else this.lists.set(key, { stamp, entry });
			return entry;
		} catch (error) {
			if (stamp === null || known === undefined) throw error;
			return { ...known.entry, error };
		}
	}

	/** `subject` with the links of its notes; the same object when they are what it has. Without them when `links` fails. */
	async withLinks(backend: Reader, subject: SubjectData): Promise<SubjectData> {
		if (sharedCode(subject.subject) !== null) return subject; // files of others, not notes imported from pages
		const key = keyOf(subject);
		const files = linksKey(subject.data);
		let run = this.runs.get(key);
		if (run?.key !== files) {
			run = {
				key: files,
				notes: Promise.resolve()
					.then(() => backend.links(subject.semester, subject.subject))
					.then((result) => result.notes, () => null),
			};
			this.runs.set(key, run);
		}
		const notes = await run.notes;
		// A failed run is tried again with the next refresh.
		if (notes === null && this.runs.get(key) === run) this.runs.delete(key);
		if (subject.linked && (notes === null || notes === subject.links)) return subject;
		const linked: SubjectData = { ...subject, links: notes ?? subject.links, linked: true };
		const known = this.lists.get(key);
		if (known?.entry === subject) known.entry = linked;
		return linked;
	}
}
