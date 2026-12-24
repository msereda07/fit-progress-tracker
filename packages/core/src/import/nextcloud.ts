// Shared materials: compares a subject's folder in the FIT Nextcloud share with its local folder (storage/shared.ts)
// and downloads what is new or changed. Nothing is ever written to the share (see net/nextcloud.ts), a file the user edited is
// never replaced, and a file the user deleted is not downloaded again unless it is asked for by name.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import type { NextcloudCheckResult, NextcloudIssue, NextcloudListResult, NextcloudSubjectResult, NextcloudSyncResult } from "../contract";
import { LiveError } from "../net/errors";
import { isFatal, type NextcloudShare, type RemoteEntry, safeName } from "../net/nextcloud";
import { matchFolders, RECORDINGS_DIR } from "../shared/nextcloud";
import { classifyPath, type FetchType, typeAllowed } from "../shared/whitelist";
import { adopt } from "../storage/adopt";
import { ensureSection, GENERAL, natural, sha256Hex, splitName, stemExt } from "../storage/adopt-scan";
import { relativeFile } from "../storage/discovery";
import { entries, field } from "../storage/manifest";
import { recordDeleted } from "../storage/remove";
import {
	deletedRows,
	fileSha256,
	itemPaths,
	ownsSharedDir,
	readState,
	sharedHome,
	type SharedState,
	writeState,
} from "../storage/shared";
import { findManifest, loadSubject, saveProgress, separateLists, subjectManifests } from "../storage/subjects";
import { ensureDir, ioError, rustJoin, safePath, writeAll } from "../storage/workspace";
import { countEvent, fileEvent, type ImportSink, phaseEvent } from "./saved";

const PARALLEL = 4;
const MAX_DEPTH = 20;
const MAX_ENTRIES = 50_000;
/** Disk space that must stay free after the downloads. */
const SPARE_BYTES = 1_000_000_000;
const STATE_INTERVAL_MS = 2000;
/** Holds unfinished downloads; its files start with `.fit-`, which every folder scan ignores. */
const PARTIAL_DIR = ".fit-partial";
const TITLE = "Shared materials";

export interface SharedRequest {
	/** Top-level folders the user does not want. */
	skip: readonly string[];
	recordings: boolean;
	/** Download just these paths (from the deleted list), in their current server version. */
	only?: readonly string[];
	/** Compare every file, also below folders that look unchanged. */
	full?: boolean;
	/** Put the files of a subject that has none yet into `Nextcloud/<CODE>/` at the top of the workspace. */
	separate?: boolean;
}

export interface SharedLimits {
	maxFileBytes: bigint;
	allowTypes?: readonly FetchType[];
}

const fail = (code: string): LiveError => new LiveError("nextcloud", code);
const reasonOf = (error: unknown): string => (error instanceof LiveError ? error.code : error instanceof Error ? error.message : String(error));
const folderNames = (found: readonly RemoteEntry[]): string[] => found.filter((e) => e.folder).map((e) => e.name);
const stat = (path: string): fs.Stats | undefined => fs.lstatSync(path, { throwIfNoEntry: false });

export function freeBytes(dir: string): number {
	const { bavail, bsize } = fs.statfsSync(dir);
	return bavail * bsize;
}

/** Runs `work` on every item, `PARALLEL` at a time; the first error stops new work and is thrown when all have ended. */
async function each<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
	let next = 0;
	let stopped = false;
	const worker = async (): Promise<void> => {
		while (!stopped && next < items.length) {
			try {
				await work(items[next++] as T);
			} catch (error) {
				stopped = true;
				throw error;
			}
		}
	};
	const ended = await Promise.allSettled(Array.from({ length: PARALLEL }, worker));
	const failure = ended.find((r) => r.status === "rejected");
	if (failure !== undefined) throw failure.reason;
}

/** Folders of the recordings area; none when the share has no such area. */
async function recordingFolders(share: NextcloudShare): Promise<RemoteEntry[]> {
	try {
		return (await share.list(RECORDINGS_DIR)).entries.filter((e) => e.folder);
	} catch (error) {
		if (error instanceof LiveError && error.code === "not-found") return [];
		throw error;
	}
}

async function subjectFolder(share: NextcloudShare, code: string): Promise<string> {
	const found = matchFolders(code, folderNames((await share.list("")).entries));
	if (found.length > 1) throw new Error(`nextcloud: ambiguous-folder: ${found.join(", ")}`);
	if (found[0] === undefined) throw fail("no-folder");
	return found[0];
}

/** Every subject of the semester, then those that have only shared materials, each with the folder of those. */
function withShared(semesterDir: string): [code: string, home: string][] {
	const root = nodePath.join(semesterDir, "..", "..");
	const codeOf = (manifest: string): string => nodePath.basename(manifest, ".toml");
	const own = subjectManifests(semesterDir);
	const codes = new Set(own.map(codeOf));
	return [
		...own.map((path): [string, string] => [codeOf(path), sharedHome(root, nodePath.dirname(path), codeOf(path), false)]),
		...separateLists(root).filter((path) => !codes.has(codeOf(path))).map((path): [string, string] => [codeOf(path), nodePath.dirname(path)]),
	];
}

/**
 * Compares the share's top level with every subject of a semester: two requests, whatever the number of subjects.
 * A null `semesterDir` only checks the link.
 */
export async function checkShare(share: NextcloudShare, semesterDir: string | null): Promise<NextcloudCheckResult> {
	const top = (await share.list("")).entries.filter((e) => e.folder);
	const recordings = top.some((e) => e.name === RECORDINGS_DIR) ? await recordingFolders(share) : [];
	const subjects = (semesterDir === null ? [] : withShared(semesterDir)).map(([code, home]) => {
		const folders = matchFolders(code, top.map((e) => e.name));
		let state: SharedState | null = null;
		try {
			state = readState(home);
		} catch {
			// An unusable local folder is reported by the sync itself.
		}
		const saved = state?.folders.get(RECORDINGS_DIR);
		const recorded = matchFolders(code, recordings.map((e) => e.name));
		const folder = folders.length === 1 ? top.find((e) => e.name === folders[0]) : undefined;
		const changed =
			folder !== undefined &&
			(state?.folders.get("") !== folder.etag ||
				(saved !== undefined && recorded.length === 1 && saved !== recordings.find((e) => e.name === recorded[0])?.etag));
		return { code, folders, synced: state !== null, changed };
	});
	return { folders: top.map(({ name, size }) => ({ name, size })), subjects };
}

/** What can be chosen for one subject. `dir` is on the disk the files go to. */
export async function checkSubject(share: NextcloudShare, code: string, dir: string): Promise<NextcloudSubjectResult> {
	const folder = await subjectFolder(share, code);
	const found = (await share.list(folder)).entries.filter((e) => !hidden(e.name));
	const recordings = await recordingFolders(share);
	const [recorded, second] = matchFolders(code, recordings.map((e) => e.name));
	return {
		folder,
		folders: found.filter((e) => e.folder && e.name !== RECORDINGS_DIR).map(({ name, size }) => ({ name, size })),
		loose: found.reduce((sum, e) => sum + (e.folder ? 0 : e.size), 0),
		recordings: recorded === undefined || second !== undefined ? null : (recordings.find((e) => e.name === recorded)?.size ?? null),
		free: freeBytes(dir),
	};
}

/** Every file of a subject's folder that a sync could store, whatever the user chose. The recordings are not listed. */
export async function listShared(share: NextcloudShare, code: string): Promise<NextcloudListResult> {
	const folder = await subjectFolder(share, code);
	const files: NextcloudListResult["files"] = [];
	let level = [""];
	for (let depth = 0; level.length > 0 && depth <= MAX_DEPTH; depth++) {
		const next: string[] = [];
		await each(level, async (at) => {
			for (const entry of (await share.list(at === "" ? folder : `${folder}/${at}`)).entries) {
				if (hidden(entry.name) || unusable(entry, at === "") !== null) continue;
				const path = at === "" ? entry.name : `${at}/${entry.name}`;
				if (entry.folder) next.push(path);
				else files.push({ path, size: entry.size });
			}
			if (files.length + next.length > MAX_ENTRIES) throw fail("too-many-files");
		});
		level = next;
	}
	return { folder, files: files.sort((a, b) => natural(a.path, b.path)) };
}

const hidden = (name: string): boolean => name.startsWith(".") || name === "__pycache__";

/** Why a server entry cannot be stored under its own name, or null. `top` is the subject's own folder. */
function unusable(entry: RemoteEntry, top: boolean): string | null {
	// These would replace, or be mistaken for, the shared list and the recordings folder.
	if (top && (entry.folder ? entry.name === RECORDINGS_DIR : /^[a-z0-9]+\.toml$/i.test(entry.name))) return "reserved-name";
	if (process.platform === "win32" && (/[<>:"|?*]|[. ]$/.test(entry.name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(entry.name))) {
		return "unusable-name";
	}
	return null;
}

/** Whether `path` is `folder` or below it. The subject's folder ("") does not contain the recordings. */
function below(folder: string, path: string): boolean {
	if (folder === "") return !below(RECORDINGS_DIR, path);
	return path === folder || path.startsWith(`${folder}/`);
}

interface Job {
	path: string;
	remote: string;
	entry: RemoteEntry;
}

class SharedSync {
	readonly result: NextcloudSyncResult;
	private readonly dir: string;
	private readonly list: string;
	private readonly state: SharedState;
	/** The state file was missing or damaged, so it is unknown which files came from the server. */
	private readonly stateLost: boolean;
	private readonly deleted: ReadonlySet<string>;
	/** Files and folders that did not succeed; the folders above them are compared again next time. */
	private readonly dirty = new Set<string>();
	private savedAt = 0;
	private partials = 0;

	constructor(
		private readonly share: NextcloudShare,
		private readonly root: string,
		private readonly semester: string,
		private readonly code: string,
		private readonly limits: SharedLimits,
		private readonly sink: ImportSink,
		private readonly free: (dir: string) => number,
		separate: boolean,
	) {
		const manifest = findManifest(root, semester, code);
		this.dir = sharedHome(root, manifest === undefined ? null : nodePath.dirname(manifest), code, separate);
		this.list = rustJoin(this.dir, `${code}.toml`);
		safePath(this.dir);
		if (stat(this.dir) !== undefined && !ownsSharedDir(this.dir, `${code}.toml`) && fs.readdirSync(this.dir).length > 0) {
			throw new Error(`${this.dir} was not made by FIT Tracker; rename that folder, then sync again`);
		}
		const saved = readState(this.dir);
		this.stateLost = saved === null;
		this.state = saved ?? { files: new Map(), folders: new Map(), filter: "" };
		this.deleted = new Set(this.missingFiles());
		this.result = { manifest: null, folder: nodePath.resolve(this.dir), added: [], updated: [], copied: [], removed_on_server: [], skipped: [], failed: [] };
	}

	private exists(path: string): boolean {
		return stat(relativeFile(this.dir, path)) !== undefined;
	}

	/** Server files the user deleted: in the state, the deleted list or (state lost) the shared list, but not on disk. */
	private missingFiles(): string[] {
		const known = new Set(this.state.files.keys());
		if (stat(this.list) !== undefined) {
			const { doc } = loadSubject(this.list);
			for (const { path } of deletedRows(doc)) known.add(path);
			if (this.stateLost) for (const item of entries(doc, "items")) for (const path of itemPaths(item)) known.add(path);
		}
		return [...known].filter((path) => !this.exists(path));
	}

	async run(request: SharedRequest): Promise<NextcloudSyncResult> {
		let failure: unknown;
		let jobs: Job[] = [];
		try {
			const folder = await subjectFolder(this.share, this.code);
			jobs = request.only === undefined ? await this.compare(folder, request) : await this.pick(folder, request.only);
			ensureDir(this.dir);
			// Until a file is in place, the folders above it must not count as up to date, also if the process is killed.
			for (const job of jobs) this.dirty.add(job.path);
			const need = jobs.reduce((sum, job) => sum + job.entry.size, 0);
			const free = this.free(this.dir);
			if (need > 0 && need + SPARE_BYTES > free) {
				throw new Error(`not enough disk space: ${gigabytes(need)} to download, ${gigabytes(free)} free`);
			}
			await this.download(jobs);
		} catch (error) {
			failure = error ?? fail("failed");
		}
		// Whatever finished is recorded, also after a cancel or a lost connection; the next sync continues from there.
		if (stat(this.dir) !== undefined) {
			// Fetching single files says nothing about the folders they are in.
			if (request.only !== undefined) this.dirty.clear();
			try {
				await this.settle();
			} catch (error) {
				failure ??= error;
			}
		}
		if (failure !== undefined) throw failure;
		const { failed } = this.result;
		if (request.only === undefined && jobs.length > 0 && failed.length >= jobs.length) {
			throw new Error(`nextcloud: nothing could be downloaded: ${failed[0]?.path}: ${failed[0]?.reason}`);
		}
		return this.result;
	}

	private checkCancelled(): void {
		if (this.sink.cancelled()) throw LiveError.cancelled();
	}

	private failed(path: string, error: unknown): void {
		this.result.failed.push({ path, reason: reasonOf(error) });
		this.dirty.add(path);
	}

	/** Lists the folders that changed and returns the files to download. */
	private async compare(folder: string, request: SharedRequest): Promise<Job[]> {
		const { state, limits, result } = this;
		const filter = JSON.stringify([[...request.skip].sort(), request.recordings, limits.allowTypes ? [...limits.allowTypes].sort() : null, String(limits.maxFileBytes)]);
		const known = request.full !== true && state.filter === filter ? state.folders : new Map<string, string>();
		const folders = new Map<string, string>();
		const jobs: Job[] = [];
		const seen = new Set<string>();
		/** Folders whose files were not looked at, so a file missing from `seen` means nothing there. */
		const unseen: string[] = [];
		let count = 0;
		let listed = 0;

		const unchanged = (path: string, etag: string): boolean => {
			if (etag === "" || known.get(path) !== etag) return false;
			for (const [at, value] of known) if (below(path, at)) folders.set(at, value);
			unseen.push(path);
			return true;
		};

		interface Folder {
			path: string;
			remote: string;
			depth: number;
		}
		let level: Folder[] = [{ path: "", remote: folder, depth: 0 }];
		if (request.recordings) {
			const names = matchFolders(this.code, (await recordingFolders(this.share)).map((e) => e.name));
			if (names.length > 1) this.failed(RECORDINGS_DIR, fail("ambiguous-folder"));
			else if (names.length === 1) level.push({ path: RECORDINGS_DIR, remote: `${RECORDINGS_DIR}/${names[0]}`, depth: 0 });
		}
		if (level.length === 1) unseen.push(RECORDINGS_DIR);

		this.sink.event(phaseEvent("scan"));
		while (level.length > 0) {
			const next: Folder[] = [];
			await each(level, async (at) => {
				this.checkCancelled();
				let listing: Awaited<ReturnType<NextcloudShare["list"]>>;
				try {
					listing = await this.share.list(at.remote);
				} catch (error) {
					if (isFatal(error) || at.path === "") throw error;
					this.failed(at.path, error);
					unseen.push(at.path);
					return;
				}
				this.sink.event(countEvent("scan", ++listed, null));
				if (at.depth === 0 && unchanged(at.path, listing.etag)) return;
				folders.set(at.path, listing.etag);
				count += listing.entries.length;
				if (count > MAX_ENTRIES) throw fail("too-many-files");
				const inside = (name: string): string => (at.path === "" ? name : `${at.path}/${name}`);
				for (const name of listing.rejected) result.skipped.push({ path: inside(name), reason: "unsafe-name" });
				for (const entry of listing.entries) {
					if (hidden(entry.name)) continue;
					const path = inside(entry.name);
					const reason = unusable(entry, at.path === "") ?? (entry.folder && at.depth >= MAX_DEPTH ? "too-deep" : null);
					if (reason !== null) {
						result.skipped.push({ path, reason });
						if (entry.folder && path !== RECORDINGS_DIR) unseen.push(path);
					} else if (!entry.folder) {
						seen.add(path);
						const job = this.plan(path, `${at.remote}/${entry.name}`, entry);
						if (job !== null) jobs.push(job);
					} else if (at.path === "" && request.skip.includes(entry.name)) {
						unseen.push(path);
					} else if (!unchanged(path, entry.etag)) {
						next.push({ path, remote: `${at.remote}/${entry.name}`, depth: at.depth + 1 });
					}
				}
			});
			level = next;
		}

		// Reported once: from now on such a file is the user's own.
		for (const path of [...state.files.keys()]) {
			if (seen.has(path) || this.deleted.has(path) || unseen.some((at) => below(at, path))) continue;
			result.removed_on_server.push(path);
			state.files.delete(path);
		}
		// Written with the state in `settle`, without the folders above anything that failed.
		state.folders = folders;
		state.filter = filter;
		return jobs;
	}

	/** What to do with one server file; null when there is nothing to download. */
	private plan(path: string, remote: string, entry: RemoteEntry): Job | null {
		if (this.deleted.has(path) || !typeAllowed(this.limits.allowTypes, classifyPath(path) as FetchType)) return null;
		if (BigInt(entry.size) > this.limits.maxFileBytes) {
			this.result.skipped.push({ path, reason: "too-large" });
			return null;
		}
		const known = this.state.files.get(path);
		if (known !== undefined && known.etag === entry.etag) return null;
		const local = stat(rustJoin(this.dir, path));
		if (local?.isFile() === true && known === undefined && local.size === entry.size) {
			// Probably an earlier download whose record was lost. Its original content is unknown, so it is never replaced.
			this.state.files.set(path, { etag: entry.etag, size: entry.size, sha256: "" });
			return null;
		}
		return { path, remote, entry };
	}

	/** Jobs for files asked for by path, whatever the folder choices say. */
	private async pick(folder: string, paths: readonly string[]): Promise<Job[]> {
		const byFolder = new Map<string, string[]>();
		for (const path of new Set(paths)) {
			if (!path.split("/").every((name) => safeName(name) && !hidden(name))) this.failed(path, fail("unsafe-name"));
			else if (!this.exists(path)) byFolder.set(splitName(path)[0], [...(byFolder.get(splitName(path)[0]) ?? []), path]);
		}
		let recorded: string | undefined;
		if ([...byFolder.keys()].some((at) => below(RECORDINGS_DIR, at))) {
			recorded = matchFolders(this.code, (await recordingFolders(this.share)).map((e) => e.name))[0];
		}
		const jobs: Job[] = [];
		await each([...byFolder], async ([at, wanted]) => {
			this.checkCancelled();
			const remote = below(RECORDINGS_DIR, at) ? `${RECORDINGS_DIR}/${recorded}${at.slice(RECORDINGS_DIR.length)}` : at === "" ? folder : `${folder}/${at}`;
			let found: RemoteEntry[] = [];
			try {
				found = (await this.share.list(remote)).entries;
			} catch (error) {
				if (isFatal(error)) throw error;
				if (reasonOf(error) !== "not-found") return wanted.forEach((path) => this.failed(path, error));
			}
			for (const path of wanted) {
				const entry = found.find((e) => !e.folder && e.name === splitName(path)[1]);
				if (entry === undefined) this.failed(path, fail("not-found"));
				else if (BigInt(entry.size) > this.limits.maxFileBytes) this.failed(path, fail("too-large"));
				else jobs.push({ path, remote: `${remote}/${entry.name}`, entry });
			}
		});
		return jobs;
	}

	private async download(jobs: readonly Job[]): Promise<void> {
		if (jobs.length === 0) return;
		const partial = this.clearPartial();
		fs.mkdirSync(partial);
		this.sink.event(phaseEvent("files"));
		let done = 0;
		try {
			await each(jobs, async (job) => {
				this.checkCancelled();
				let failure: [string, string] | null = null;
				try {
					await this.fetch(job, rustJoin(partial, `.fit-${this.partials++}`));
					this.dirty.delete(job.path);
				} catch (error) {
					if (isFatal(error)) throw error;
					this.failed(job.path, error);
					failure = [reasonOf(error), reasonOf(error)];
				}
				this.sink.event(fileEvent(++done, jobs.length, job.path, splitName(job.path)[1], failure === null ? "downloaded" : "failed", failure));
				if (Date.now() - this.savedAt > STATE_INTERVAL_MS) this.saveState();
			});
		} finally {
			this.clearPartial();
		}
	}

	private clearPartial(): string {
		const partial = rustJoin(this.dir, PARTIAL_DIR);
		safePath(partial);
		fs.rmSync(partial, { recursive: true, force: true });
		return partial;
	}

	private async fetch(job: Job, temp: string): Promise<void> {
		const hash = createHash("sha256");
		let size = 0;
		const fd = fs.openSync(temp, "wx");
		try {
			await this.share.download(job.remote, (chunk) => {
				size += chunk.length;
				if (size > job.entry.size) throw fail("size-mismatch");
				writeAll(fd, chunk);
				hash.update(chunk);
			});
			if (size !== job.entry.size) throw fail("size-mismatch");
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		await this.publish(job, temp, hash.digest("hex"));
	}

	/** Puts a finished download in place. The local file is looked at only now, so an edit made meanwhile is seen. */
	private async publish(job: Job, temp: string, sha256: string): Promise<void> {
		const { path, entry } = job;
		const target = relativeFile(this.dir, path);
		const known = this.state.files.get(path);
		const record = { etag: entry.etag, size: entry.size, sha256 };
		const local = stat(target);
		if (local === undefined) {
			// Deleted while its new version was on the way: the user's deletion counts.
			if (known !== undefined && !this.deleted.has(path)) return;
			ensureDir(nodePath.dirname(target));
			move(temp, target);
			this.result.added.push(path);
		} else if (!local.isFile()) {
			throw fail("not-a-file");
		} else {
			const before = await fileSha256(target);
			if (before !== sha256) {
				if (known !== undefined && before === known.sha256) {
					move(temp, target);
					this.result.updated.push(path);
				} else {
					const copy = await this.copyName(path, entry.modified, sha256);
					if (copy !== null) {
						move(temp, relativeFile(this.dir, copy));
						this.result.copied.push({ path, copy });
					}
				}
			}
		}
		this.state.files.set(path, record);
	}

	/** `name (server YYYY-MM-DD).ext`, numbered when taken; null when that copy already exists with the same content. */
	private async copyName(path: string, modified: string | null, sha256: string): Promise<string | null> {
		const [folder, name] = splitName(path);
		const [stem, ext] = stemExt(name);
		const day = modified ?? new Date().toISOString().slice(0, 10);
		for (let n = 1; ; n++) {
			const copy = `${folder === "" ? "" : `${folder}/`}${stem} (server ${day}${n === 1 ? "" : ` ${n}`})${ext === "" ? "" : `.${ext}`}`;
			const full = relativeFile(this.dir, copy);
			const taken = stat(full);
			if (taken === undefined) return copy;
			if (taken.isFile() && (await fileSha256(full)) === sha256) return null;
		}
	}

	private saveState(): void {
		const folders = new Map([...this.state.folders].filter(([at]) => ![...this.dirty].some((path) => path === at || below(at, path))));
		// Unlike a missing entry (recordings are off), an empty ETag means "compare this again".
		if (this.state.folders.has(RECORDINGS_DIR) && !folders.has(RECORDINGS_DIR)) folders.set(RECORDINGS_DIR, "");
		writeState(this.dir, { ...this.state, folders });
		this.savedAt = Date.now();
	}

	/** Saves the state and brings the shared list in line with the files on disk. Ratings and done states stay. */
	private async settle(): Promise<void> {
		this.saveState();
		const listed = stat(this.list) !== undefined;
		if (listed) this.moveMissingToDeleted();
		await adopt(this.root, {
			semester: this.semester,
			folder: nodePath.relative(nodePath.resolve(this.root), nodePath.resolve(this.dir)),
			apply: true,
			baseSha256: listed ? sha256Hex(fs.readFileSync(this.list)) : "none",
			...(listed ? {} : { code: this.code, title: TITLE }),
		});
		if (!listed) this.moveMissingToDeleted();
		this.result.manifest = nodePath.resolve(this.list);
	}

	private moveMissingToDeleted(): void {
		const { doc, bytes } = loadSubject(this.list);
		for (const { row, path } of deletedRows(doc)) if (this.exists(path)) doc.removeTable(doc.root, "links", row);
		const record = (path: string, section: string): void => {
			recordDeleted(doc, path, section, this.state.files.get(path)?.size ?? null);
		};
		const fromServer = (path: string): boolean => this.stateLost || this.state.files.has(path);
		for (const item of [...entries(doc, "items")]) {
			const gone = itemPaths(item).filter((path) => !this.exists(path) && fromServer(path));
			if (gone.length === 0) continue;
			for (const path of gone) record(path, field(item, "section"));
			// Without its own file the item goes; a companion that is still there becomes an item in the following `adopt`.
			if (gone.includes(item.str("path") ?? "")) doc.removeTable(doc.root, "items", item);
			else doc.setValue(item, "companions", itemPaths(item).slice(1).filter((path) => !gone.includes(path)));
		}
		const recorded = new Set(deletedRows(doc).map(({ path }) => path));
		for (const path of this.state.files.keys()) {
			if (recorded.has(path) || this.exists(path)) continue;
			record(path, ensureSection(doc, path.includes("/") ? (path.split("/")[0] as string) : GENERAL).id);
		}
		saveProgress(this.list, doc, bytes);
	}
}

const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

function move(from: string, to: string): void {
	try {
		fs.renameSync(from, to);
	} catch (error) {
		throw ioError(to, error);
	}
}

/** Downloads what is new or changed for one subject. `free` is replaced only by tests. */
export async function syncShared(
	share: NextcloudShare,
	root: string,
	semester: string,
	code: string,
	request: SharedRequest,
	limits: SharedLimits,
	sink: ImportSink,
	free: (dir: string) => number = freeBytes,
): Promise<NextcloudSyncResult> {
	return new SharedSync(share, root, semester, code, limits, sink, free, request.separate === true).run(request);
}
