// Port of `src/import/saved.rs`: publishes a parsed course (saved HTML collection or live downloads) into a
// subject folder, plus `web::artifact_links`. Ordering follows the Rust `BTreeMap`s (UTF-8 byte order); errors
// are thrown `Error`s with the Rust texts.

import * as fs from "node:fs";
import type { LiveError } from "../net/errors";
import type { StagedFile } from "../net/http";
import { byteCompare, byteLen, sortedKeys, trim, trimMatches } from "../shared/text";
import { relativeFile } from "../storage/discovery";
import {
	type ArtifactInput,
	artifact,
	artifactBaselinePaths,
	artifactForUrl,
	assessArtifact,
	COMPLETE,
	get,
	loadObservation,
	type MaterialProvenance,
	type PublicationOutcome,
	publishAssessedArtifact,
	publishesLocalChange,
	readRegular,
	recordFailure,
	recordLocalUpdate,
	retireUnchanged,
	selectArtifactPath,
	set,
	stemAndExt,
	upsertSection,
	upsertWork,
	validateMetadata,
} from "../storage/import";
import { entries, load, newSubject, publishNew, replaceChecked } from "../storage/manifest";
import { refreshProgress } from "../storage/progress";
import { ensureDir, ioMessage, isCode, rustJoin, safePath } from "../storage/workspace";
import type { Table, TomlDocument } from "../toml/document";
import {
	cycleSourceLinks,
	fileNameOfUrl,
	folderFileSuffix,
	noteAliases,
	noteDependencies,
	renderActivity,
	renderCourseWithHubs,
	renderSectionHub,
	resolveLocalFiles,
} from "./markdown";
import type { Activity, Course, Diagnostic, FileReference, LinkMap, Section, Source } from "./model";
import { readSavedCourse, urlKey } from "./moodle";
import { observeNote, type Projection, type SemanticKind, tryReason } from "./refresh";

export interface MaterialResult {
	reference: FileReference;
	/** The staged download, or why it failed. */
	staged: StagedFile | LiveError;
}
export type MaterialInput = { kind: "saved" } | { kind: "live"; results: readonly MaterialResult[] };
export const SAVED: MaterialInput = { kind: "saved" };

export interface OrganisationChange {
	source_id: string;
	work_item_id: string | null;
	title: string;
	reason: string;
}
export interface ImportReport {
	manifest: string;
	root_note: string | null;
	work_items: number;
	diagnostics: Diagnostic[];
	organisation: OrganisationChange[];
}

/** The part of Rust `import::sink::Sink` that publication uses. */
export interface ImportSink {
	event(event: unknown): void;
	cancelled(): boolean;
}
const SILENT: ImportSink = { event() {}, cancelled: () => false };

export function phaseEvent(phase: string): unknown {
	return { v: 1, event: "phase", phase };
}
export function countEvent(phase: string, done: number, total: number | null): unknown {
	return { v: 1, event: "count", phase, done, total };
}
/** One file step; `failure` is `[code, message]` for `failed` and `skipped`; `signIn` the sign-in page that blocked it. */
export function fileEvent(
	done: number,
	total: number,
	sourceId: string,
	title: string,
	outcome: string,
	failure: [string, string] | null,
	signIn: string | null = null,
): unknown {
	const event: Record<string, unknown> = { v: 1, event: "file", phase: "files", done, total, source_id: sourceId, title, outcome };
	if (failure !== null) {
		event.code = failure[0];
		event.message = failure[1];
	}
	if (signIn !== null) event.sign_in = signIn;
	return event;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const isFailure = (staged: StagedFile | LiveError): staged is LiveError => staged instanceof Error;
const lastSegment = (id: string): string => id.slice(id.lastIndexOf(":") + 1);
/** Yields to the event loop so the stdin cancel watcher can run before a cancellation check. */
const yieldTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Folder or file name from an untrusted title. Path separators become `-` ("2026/27" stays readable as "2026-27");
 * other characters that are unsafe in file names are dropped.
 */
export function name(title: string, fallback: string): string {
	let out = "";
	for (const raw of title) {
		if (/[\u0000-\u001f\u007f-\u009f]/.test(raw) || ':*?"<>'.includes(raw)) continue;
		const ch = "/\\|".includes(raw) ? "-" : raw;
		if (ch === "-" && out.endsWith("-")) continue;
		if (byteLen(out) + byteLen(ch) > 120) break;
		out += ch;
	}
	const trimmed = trim(trimMatches(trim(out), "."));
	return trimmed === "" ? fallback : trimmed;
}

function isFile(path: string): boolean {
	try {
		return fs.statSync(path).isFile();
	} catch {
		return false;
	}
}
function isDir(path: string): boolean {
	try {
		return fs.statSync(path).isDirectory();
	} catch {
		return false;
	}
}
function exists(path: string): boolean {
	try {
		fs.statSync(path);
		return true;
	} catch {
		return false;
	}
}
const relativeIsFile = (subject: string, path: string): boolean => {
	try {
		return isFile(relativeFile(subject, path));
	} catch {
		return false;
	}
};

// ---------- `std::path::Path` component helpers ----------

function comps(p: string): { root: boolean; parts: string[] } {
	const root = p.startsWith("/");
	const parts = p.split("/").filter((x, i) => x !== "" && (x !== "." || (i === 0 && !root)));
	return { root, parts };
}
function pathParent(p: string): string | undefined {
	const c = comps(p);
	if (c.parts.length === 0) return undefined;
	return (c.root ? "/" : "") + c.parts.slice(0, -1).join("/");
}
function stripPrefix(p: string, base: string): string | undefined {
	const a = comps(p);
	const b = comps(base);
	if (a.root !== b.root || b.parts.length > a.parts.length) return undefined;
	for (let i = 0; i < b.parts.length; i++) if (a.parts[i] !== b.parts[i]) return undefined;
	return a.parts.slice(b.parts.length).join("/");
}

function moodleField(doc: TomlDocument, key: string, value: string): void {
	if (!doc.root.has("moodle")) doc.setTable(doc.root, "moodle");
	const t = doc.root.table("moodle");
	if (t === undefined) throw new Error("Moodle metadata must be a table");
	set(doc, t, key, value);
}

function artifactId(doc: TomlDocument, owner: string, url: string, reserved: Set<string>): string {
	const found = artifactForUrl(doc, owner, url);
	const known = found === undefined ? undefined : get(found, "id");
	if (known !== undefined) return known;
	let n = 1;
	while (reserved.has(`artifact-${n}`)) n++;
	const id = `artifact-${n}`;
	reserved.add(id);
	return id;
}

export function setWorkPath(doc: TomlDocument, id: string | null, path: string | null): void {
	if (id === null) return;
	const t = entries(doc, "items").find((t) => get(t, "id") === id);
	if (t === undefined) return;
	if (path !== null) set(doc, t, "path", path);
	else doc.remove(t, "path");
}

/** Location of an artifact's first published version. Root and hubs link each other here so a new version of one never rewrites the other. */
function firstPath(doc: TomlDocument, id: string): string | undefined {
	const v = artifact(doc, id)?.aot("versions")?.[0];
	return v === undefined ? undefined : get(v, "path");
}

/** `web::artifact_links`: local file of every published artifact keyed by source URL and aliases. */
export function artifactLinks(destination: string, doc: TomlDocument, ownerPrefix: string | null): LinkMap {
	const links: LinkMap = new Map();
	for (const t of doc.root.aot("artifacts") ?? []) {
		if (ownerPrefix !== null && !(get(t, "owner_source_id") ?? "").startsWith(ownerPrefix)) continue;
		const path = get(t, "path");
		if (path === undefined || !relativeIsFile(destination, path)) continue;
		const aliases = t.value("source_urls");
		const urls = [get(t, "source_url"), ...(Array.isArray(aliases) ? aliases : [])].filter((u): u is string => typeof u === "string");
		for (const url of urls) links.set(urlKey(url), path);
	}
	return links;
}

interface Note {
	input: ArtifactInput;
	activity: Activity | null;
}
interface Hub {
	section: Section;
	input: ArtifactInput;
	/** Collision-free location the root note links to; sits in the hub's final directory. */
	predicted: string;
}
type BytesSource = { kind: "file"; path: string } | { kind: "baselines"; source: string; rendered: string } | { kind: "live"; staged: StagedFile };
interface Pending {
	input: ArtifactInput;
	source: BytesSource;
}

function loadPending(pending: Pending): void {
	const s = pending.source;
	if (s.kind === "file") {
		const b = readRegular(s.path, null);
		pending.input.upstream = b;
		pending.input.rendered = b;
	} else if (s.kind === "baselines") {
		pending.input.upstream = readRegular(s.source, null);
		pending.input.rendered = readRegular(s.rendered, null);
	} else {
		const b = readRegular(s.staged.path, Number(s.staged.maxBytes));
		if (b.length !== s.staged.bytes) throw new Error("staged-source-changed");
		pending.input.upstream = b;
		pending.input.rendered = b;
	}
}

function allReferences(course: Course): FileReference[] {
	return [
		...sortedKeys(course.direct_files).flatMap((k) => course.direct_files.get(k) ?? []),
		...course.sections.flatMap((s) => s.activities.flatMap((a) => a.files)),
	];
}

function trustedMaterials(course: Course, materials: MaterialInput): Map<string, MaterialResult> {
	const map = new Map<string, MaterialResult>();
	if (materials.kind !== "live") return map;
	if (course.input_dir !== null || course.sections.some((s) => s.capture_dir !== null || s.activities.some((a) => a.capture !== null))) {
		throw new Error("live course has fabricated local provenance");
	}
	const refs = allReferences(course);
	for (const result of materials.results) {
		const r = result.reference;
		if (!refs.some((f) => f.source.id === r.source.id && f.owner_id === r.owner_id && urlKey(f.source.url) === urlKey(r.source.url))) {
			throw new Error("unobserved source material");
		}
		if (map.has(r.source.id)) throw new Error("duplicate source material");
		map.set(r.source.id, result);
		const f = result.staged;
		if (isFailure(f)) continue;
		if (f.source.id !== r.source.id || f.ownerId !== r.owner_id || urlKey(f.originalUrl) !== urlKey(r.source.url)) {
			throw new Error("mismatched source material");
		}
		const relative = stripPrefix(f.path, f.stageRoot);
		if (relative === undefined) throw new Error("foreign staged path");
		const path = relativeFile(f.stageRoot, relative);
		let stat: fs.Stats;
		try {
			stat = fs.statSync(path);
		} catch {
			throw new Error("missing staged file");
		}
		if (!stat.isFile() || stat.size !== f.bytes || BigInt(f.bytes) > f.maxBytes) throw new Error("invalid staged file");
	}
	return map;
}

function equalStages(a: StagedFile, b: StagedFile): boolean {
	if (a.bytes !== b.bytes) return false;
	const expected = a.bytes;
	safePath(a.path);
	safePath(b.path);
	const open = (p: string): number => {
		try {
			return fs.openSync(p, "r");
		} catch {
			throw new Error("material-read-failed");
		}
	};
	const fa = open(a.path);
	let fb: number;
	try {
		fb = open(b.path);
	} catch (error) {
		fs.closeSync(fa);
		throw error;
	}
	try {
		const left = Buffer.alloc(8192);
		const right = Buffer.alloc(8192);
		let received = 0;
		const read = (fd: number, buf: Buffer, length: number): number => {
			try {
				return fs.readSync(fd, buf, 0, length, null);
			} catch {
				throw new Error("material-read-failed");
			}
		};
		for (;;) {
			const n = read(fa, left, Math.min(8192, expected - received));
			if (n === 0) {
				if (received !== expected) throw new Error("staged-source-changed");
				return read(fb, right, Math.min(8192, Math.max(expected - received, 0))) === 0;
			}
			received += n;
			let got = 0;
			while (got < n) {
				const m = read(fb, right.subarray(got) as Buffer, n - got);
				if (m === 0) throw new Error("material-read-failed");
				got += m;
			}
			if (!left.subarray(0, n).equals(right.subarray(0, n))) return false;
		}
	} finally {
		fs.closeSync(fa);
		fs.closeSync(fb);
	}
}

function render(note: Note, course: Course, path: string, map: LinkMap, hubs: ReadonlyMap<string, string>): Buffer {
	const text = note.activity !== null ? renderActivity(note.activity, path, map) : renderCourseWithHubs(course, path, map, hubs);
	return Buffer.from(text, "utf8");
}

export async function importSaved(html: string, destination: string, codeOverride: string | null, sink: ImportSink = SILENT): Promise<ImportReport> {
	sink.event(phaseEvent("pages"));
	await yieldTurn();
	if (sink.cancelled()) throw new Error("import: cancelled");
	const course = readSavedCourse(html, codeOverride);
	return publishCourse(course, destination, SAVED, sink);
}

const isNoteKind = (a: Activity): boolean => a.kind === "assignment" || a.kind === "page" || a.kind === "resource";

export async function publishCourse(course: Course, destinationArg: string, materials: MaterialInput, sink: ImportSink = SILENT): Promise<ImportReport> {
	let inputDir: string | null = null;
	if (materials.kind === "saved") {
		if (course.input_dir === null) throw new Error("saved course has no local input provenance");
		inputDir = course.input_dir;
	}
	const live = trustedMaterials(course, materials);
	const isLive = materials.kind === "live";
	safePath(destinationArg);
	const destination = destinationArg.startsWith("/") ? destinationArg : rustJoin(process.cwd(), destinationArg);
	const manifestPath = rustJoin(destination, `${course.code}.toml`);
	safePath(manifestPath);
	let doc: TomlDocument;
	let original: Buffer | null = null;
	if (exists(manifestPath)) {
		const loaded = load(manifestPath);
		doc = loaded.doc;
		original = loaded.bytes;
	} else {
		doc = newSubject(course.code, course.title);
	}
	if (doc.root.str("code") !== course.code) throw new Error("destination manifest code conflicts with course");
	const moodle = doc.data.moodle;
	const source = typeof moodle === "object" && moodle !== null ? (moodle as Record<string, unknown>).source_id : undefined;
	if (typeof source === "string" && source !== course.source.id) throw new Error("destination belongs to another Moodle course");
	if (isDir(destination)) {
		let names: string[];
		try {
			names = fs.readdirSync(destination);
		} catch (error) {
			throw new Error(ioMessage(error));
		}
		for (const entry of names) {
			const [stem, ext] = stemAndExt(entry);
			if (ext === "toml" && stem !== course.code && isCode(stem)) throw new Error("destination contains another subject manifest");
		}
	}
	validateMetadata(destination, doc);
	const historical = doc.clone();
	const organisation: OrganisationChange[] = [];
	moodleField(doc, "source_id", course.source.id);
	moodleField(doc, "source_url", course.source.url);
	moodleField(doc, "source_title", course.title);
	const reserved = new Set((doc.root.aot("artifacts") ?? []).map((t) => get(t, "id")).filter((id): id is string => id !== undefined));
	let destinationLinks: LinkMap;
	let inputLinks: LinkMap;
	let inputDiagnostics: Diagnostic[];
	if (inputDir !== null) {
		destinationLinks = resolveLocalFiles(course, destination, doc).map;
		const resolved = resolveLocalFiles(course, inputDir, doc);
		inputLinks = resolved.map;
		inputDiagnostics = resolved.diagnostics;
	} else {
		destinationLinks = new Map();
		for (const f of allReferences(course)) {
			const path = artifactForUrl(doc, f.owner_id, f.source.url)?.str("path");
			if (path !== undefined && relativeIsFile(destination, path)) destinationLinks.set(urlKey(f.source.url), path);
		}
		inputLinks = new Map();
		inputDiagnostics = [];
	}
	const diagnostics: Diagnostic[] = course.diagnostics.map((d) => ({ ...d }));
	const binaryInputs: Pending[] = [];
	const unavailable: [string, string, string][] = [];
	const notes = new Map<string, Note>();
	// Links the user imported separately ("Import more") resolve to their local copies.
	const retainedLinks = artifactLinks(destination, doc, "extra:");
	for (const a of course.sections.flatMap((s) => s.activities)) {
		if (a.detail_html === null && a.kind !== "resource") {
			const path = artifactForUrl(doc, a.source.id, a.source.url)?.str("path");
			if (path !== undefined && relativeIsFile(destination, path)) retainedLinks.set(urlKey(a.source.url), path);
		}
	}
	const stagedOf = (f: FileReference): StagedFile | undefined => {
		const m = live.get(f.source.id);
		return m === undefined || isFailure(m.staged) ? undefined : m.staged;
	};
	const hubSections: [Section, string][] = [];
	for (const s of course.sections) {
		let preferred: string | undefined;
		if (s.capture_dir !== null && inputDir !== null) {
			const stripped = stripPrefix(s.capture_dir, inputDir);
			if (stripped !== undefined && stripped !== "") preferred = stripped;
		}
		const sid = upsertSection(doc, s, preferred ?? name(s.title, "section"));
		const sectionPath = entries(doc, "sections").find((t) => get(t, "id") === sid)?.str("path");
		if (sectionPath === undefined) throw new Error("imported section has no path");
		hubSections.push([s, sectionPath]);
		for (const context of [...s.activities, null] as (Activity | null)[]) {
			if (context !== null) {
				const old = entries(historical, "items").find((t) => get(t, "source_id") === context.source.id);
				const oldTitle = old === undefined ? undefined : get(old, "source_title");
				if (old !== undefined && oldTitle !== undefined && oldTitle !== context.title) {
					organisation.push({ source_id: context.source.id, work_item_id: get(old, "id") ?? null, title: context.title, reason: "title-changed" });
				}
			}
			const direct = course.direct_files.get(s.source.id) ?? [];
			const ownerId = context !== null ? context.source.id : course.source.id;
			const ownerTitle = context !== null ? context.title : s.title;
			const assignment = context !== null && context.kind === "assignment";
			const refs = context !== null ? context.files : direct;
			let directory: string | undefined;
			if (context?.capture != null && inputDir !== null) {
				const parent = pathParent(context.capture);
				if (parent !== undefined) directory = stripPrefix(parent, inputDir);
			}
			directory ??= context !== null ? `${sectionPath}/${name(ownerTitle, "activity")}` : sectionPath;
			const groups = new Map<string, FileReference[]>();
			for (const f of refs) {
				const key = urlKey(f.source.url);
				const local = inputLinks.get(key) ?? destinationLinks.get(key);
				// A physical match is evidence for intro/content aliases only within this owner.
				let group: string;
				if (isLive) {
					const staged = stagedOf(f);
					const stored = artifactForUrl(doc, ownerId, f.source.url)?.str("id");
					group = staged !== undefined ? `remote:${urlKey(staged.finalUrl)}` : stored !== undefined ? `artifact:${stored}` : `url:${key}`;
				} else {
					group = local !== undefined ? `local:${local}` : `url:${key}`;
				}
				const list = groups.get(group) ?? [];
				list.push(f);
				groups.set(group, list);
			}
			// One file linked by unrelated URLs of this owner (a folder entry and the folder description) is stored
			// once: identical bytes under one file name join the earlier group, unless both are folder entries. When
			// both were stored before, the folder entry's copy stays and the other is retired if unchanged; with user
			// progress or edits both stay as they are.
			const staged = (g: readonly FileReference[]): StagedFile | undefined => {
				for (const f of g) {
					const found = stagedOf(f);
					if (found !== undefined) return found;
				}
				return undefined;
			};
			const entry = (g: readonly FileReference[]): boolean => g.some((f) => f.source.url.includes("/content/"));
			const merged: FileReference[][] = [];
			for (const groupKey of sortedKeys(groups)) {
				const group = groups.get(groupKey) as FileReference[];
				let target: number | undefined;
				const stage = staged(group);
				if (isLive && stage !== undefined) {
					for (const [n, kept] of merged.entries()) {
						const other = staged(kept);
						if (other === undefined) continue;
						if (!(entry(kept) && entry(group)) && fileNameOfUrl(other.finalUrl) === fileNameOfUrl(stage.finalUrl) && equalStages(other, stage)) {
							target = n;
							break;
						}
					}
				}
				if (target === undefined) {
					merged.push(group);
					continue;
				}
				const stored = (g: readonly FileReference[]): string | undefined => {
					for (const f of g) {
						const id = artifactForUrl(doc, ownerId, f.source.url)?.str("id");
						if (id !== undefined) return id;
					}
					return undefined;
				};
				const kept = merged[target] as FileReference[];
				const mine = stored(group);
				const keptId = stored(kept);
				const retire = mine !== undefined && keptId !== undefined && mine !== keptId ? (entry(group) && !entry(kept) ? keptId : mine) : undefined;
				const joined = retire === undefined ? true : retireUnchanged(destination, doc, retire);
				if (joined) kept.push(...group);
				else merged.push(group);
			}
			for (const group of merged) {
				const stages = group.map(stagedOf).filter((s): s is StagedFile => s !== undefined);
				const firstStage = stages[0];
				if (firstStage !== undefined) {
					for (const next of stages.slice(1)) if (!equalStages(firstStage, next)) throw new Error("conflicting downloaded source aliases");
				}
				const sorted = [...group].sort((x, y) => {
					const cx = x.source.url.includes("/content/") ? 0 : 1;
					const cy = y.source.url.includes("/content/") ? 0 : 1;
					return cx !== cy ? cx - cy : byteCompare(x.source.url, y.source.url);
				});
				let f = sorted[0] as FileReference;
				const existingWork = new Set(
					sorted.map((r) => artifactForUrl(doc, ownerId, r.source.url)?.str("work_item_id")).filter((w): w is string => w !== undefined),
				);
				if (existingWork.size > 1) {
					throw new Error(`${ownerTitle}: multiple existing work items now match one file; reconcile their progress in the manifest before retrying`);
				}
				let existing: Table | undefined;
				for (const r of sorted) {
					existing = artifactForUrl(doc, ownerId, r.source.url);
					if (existing !== undefined) break;
				}
				const primary = existing?.str("source_url");
				if (primary !== undefined) f = sorted.find((r) => r.source.url === primary) ?? f;
				const existingItem = existing?.str("work_item_id");
				const itemSource =
					existingItem === undefined ? undefined : entries(doc, "items").find((t) => get(t, "id") === existingItem)?.str("source_id");
				const sourceRef: Source = { id: itemSource ?? f.source.id, url: primary ?? f.source.url };
				const key = urlKey(f.source.url);
				let sourcePath: string | null = null;
				if (inputDir !== null) {
					const fromInput = inputLinks.get(key);
					if (fromInput !== undefined) sourcePath = rustJoin(inputDir, fromInput);
					else if (existing?.str("path") === undefined) {
						// Untracked destination downloads are evidence; tracked local edits are not upstream.
						const fromDestination = destinationLinks.get(key);
						if (fromDestination !== undefined) sourcePath = rustJoin(destination, fromDestination);
					}
				}
				let retainedBaselines: [string, string] | null = null;
				if (sourcePath === null && destinationLinks.has(key) && inputDir !== null) {
					retainedBaselines = existing === undefined ? null : artifactBaselinePaths(destination, existing);
					if (retainedBaselines === null) throw new Error("saved source unavailable and artifact baseline missing; existing files preserved");
				}
				let fallback = firstStage !== undefined ? fileNameOfUrl(firstStage.finalUrl) : undefined;
				fallback ??= fileNameOfUrl(f.source.url);
				if (fallback === "view.php" || fallback === "pluginfile.php") fallback = undefined;
				const fallbackFilename = fallback ?? (f.label === "" ? "resource.bin" : name(f.label, "resource.bin"));
				const relativeSource =
					inputDir === null ? (folderFileSuffix(f.source.url) ?? (firstStage !== undefined ? folderFileSuffix(firstStage.finalUrl) : undefined)) : undefined;
				const preferred =
					destinationLinks.get(key) ??
					inputLinks.get(key) ??
					`${directory}/${relativeSource !== undefined ? relativeSource.map((c) => name(c, "file")).join("/") : name(fallbackFilename, "resource.bin")}`;
				const work = assignment ? null : upsertWork(doc, sourceRef, sid, fallbackFilename, "file", destinationLinks.get(key) ?? null);
				const id = artifactId(doc, ownerId, sourceRef.url, reserved);
				let data: BytesSource | null = null;
				if (firstStage !== undefined) data = { kind: "live", staged: firstStage };
				else if (sourcePath !== null) data = { kind: "file", path: sourcePath };
				else if (retainedBaselines !== null) data = { kind: "baselines", source: retainedBaselines[0], rendered: retainedBaselines[1] };
				const input: ArtifactInput = {
					id,
					owner_source_id: ownerId,
					work_item_id: work,
					source_url: sourceRef.url,
					source_urls: sorted.map((r) => r.source.url),
					preferred_path: preferred,
					upstream: new Uint8Array(),
					rendered: new Uint8Array(),
					reuse_local: firstStage?.path ?? sourcePath,
				};
				if (data === null) {
					let transferError: LiveError | undefined;
					for (const r of sorted) {
						const m = live.get(r.source.id);
						if (m !== undefined && isFailure(m.staged)) {
							transferError = m.staged;
							break;
						}
					}
					const transfer = transferError?.message;
					const ambiguous = sorted.some((r) => inputDiagnostics.some((d) => d.source_id === r.source.id && d.code === "ambiguous-local-file"));
					recordFailure(
						doc,
						input,
						inputDir === null ? "failed" : ambiguous ? "ambiguous" : "unavailable",
						inputDir === null ? (transfer ?? "live file transfer unavailable") : "no uniquely matched saved file",
					);
					diagnostics.push({
						source_id: f.source.id,
						code: inputDir === null ? (transferError?.code ?? "download-failed") : ambiguous ? "ambiguous-local-file" : "unavailable-file",
						message: transfer !== undefined ? `${ownerTitle}: ${f.label}: ${transfer}` : `${ownerTitle}: ${f.label}`,
					});
					unavailable.push([f.source.id, f.label, ambiguous ? "ambiguous-local-file" : "unavailable-file"]);
					const path = destinationLinks.get(key);
					if (path !== undefined) for (const alias of input.source_urls) retainedLinks.set(urlKey(alias), path);
				} else {
					const pending: Pending = { input, source: data };
					const old = binaryInputs.find((p) => p.input.id === pending.input.id);
					if (old === undefined) binaryInputs.push(pending);
					else if (old.source.kind === "live" && pending.source.kind === "live" && equalStages(old.source.staged, pending.source.staged)) {
						for (const alias of pending.input.source_urls) if (!old.input.source_urls.includes(alias)) old.input.source_urls.push(alias);
					} else {
						throw new Error("conflicting pending source aliases");
					}
				}
			}
			if (context === null || context.kind === "resource") continue;
			const a = context;
			if (a.detail_html !== null) {
				const work = isNoteKind(a) ? upsertWork(doc, a.source, sid, a.title, "note", null) : null;
				const id = artifactId(doc, a.source.id, a.source.url, reserved);
				notes.set(urlKey(a.source.url), {
					input: {
						id,
						owner_source_id: a.source.id,
						work_item_id: work,
						source_url: a.source.url,
						source_urls: [],
						preferred_path: `${directory}/index.md`,
						upstream: new Uint8Array(),
						rendered: new Uint8Array(),
						reuse_local: null,
					},
					activity: a,
				});
			} else if (isNoteKind(a)) {
				upsertWork(doc, a.source, sid, a.title, "note", null);
			}
		}
	}
	const rootId = artifactId(doc, course.source.id, course.source.url, reserved);
	moodleField(doc, "root_artifact_id", rootId);
	const rootKey = urlKey(course.source.url);
	notes.set(rootKey, {
		input: {
			id: rootId,
			owner_source_id: course.source.id,
			work_item_id: null,
			source_url: course.source.url,
			source_urls: [],
			preferred_path: `${course.code}.md`,
			upstream: new Uint8Array(),
			rendered: new Uint8Array(),
			reuse_local: null,
		},
		activity: null,
	});
	validateMetadata(destination, doc);
	refreshProgress(doc);
	for (const p of binaryInputs) relativeFile(destination, p.input.preferred_path);
	for (const note of notes.values()) relativeFile(destination, note.input.preferred_path);
	const cycles = cycleSourceLinks(course);
	const blocked = cycles.blocked;
	diagnostics.push(...cycles.diagnostics);
	const graph = noteDependencies(course);
	const aliases = noteAliases(course);
	for (const [consumer, edges] of graph) {
		const keys = blocked.get(consumer);
		if (keys !== undefined) for (const k of keys) edges.delete(k);
	}
	await yieldTurn();
	if (sink.cancelled()) throw new Error("import: cancelled");
	// Publication is indivisible with respect to cancellation.
	sink.event(phaseEvent("publish"));
	ensureDir(destination);
	for (const s of entries(doc, "sections")) {
		const path = get(s, "path");
		if (path !== undefined) ensureDir(relativeFile(destination, path));
	}
	const links = retainedLinks;
	let localChange = false;
	const total = binaryInputs.length + unavailable.length;
	let done = 0;
	sink.event(countEvent("files", 0, total));
	for (const [sourceId, title, code] of unavailable) {
		done += 1;
		sink.event(fileEvent(done, total, sourceId, title, "failed", [code, "No uniquely matched saved file"]));
	}
	for (const pending of binaryInputs) {
		done += 1;
		try {
			loadPending(pending);
		} catch (error) {
			const code = message(error);
			sink.event(fileEvent(done, total, pending.input.id, pending.input.preferred_path, "failed", ["material-read-failed", code]));
			recordFailure(doc, pending.input, "failed", code);
			diagnostics.push({ source_id: pending.input.owner_source_id, code: "material-read-failed", message: code });
			const path = artifact(doc, pending.input.id)?.str("path");
			if (path !== undefined && relativeIsFile(destination, path)) for (const alias of pending.input.source_urls) links.set(urlKey(alias), path);
			continue;
		}
		const provenance: MaterialProvenance = pending.source.kind === "baselines" ? "RetainedBaseline" : "ObservedBytes";
		const i = pending.input;
		const assessment = assessArtifact(destination, historical, i, "binary", null, provenance, COMPLETE);
		const result = publishAssessedArtifact(destination, doc, i, null, assessment);
		const outcome = fileOutcome(result.outcome);
		sink.event(fileEvent(done, total, i.id, i.preferred_path, outcome, null));
		sink.event(countEvent("files", done, total));
		localChange ||= publishesLocalChange(result.outcome);
		diagnostics.push(...result.diagnostics);
		if (result.path !== null) {
			setWorkPath(doc, i.work_item_id, result.path);
			links.set(urlKey(i.source_url), result.path);
			for (const alias of i.source_urls) links.set(urlKey(alias), result.path);
		}
	}
	// Hubs are generated notes without work items; their owner IDs must stay under the course.
	const hubs: Hub[] = [];
	const hubPaths = new Map<string, string>();
	const taken = new Set<string>();
	for (const [section, sectionPath] of hubSections) {
		const owner = `${course.source.id}:cm:hub-${lastSegment(section.source.id)}`;
		const id = artifactId(doc, owner, section.source.url, reserved);
		const preferred = `${sectionPath}/${name(section.title, "section")}.md`;
		const predicted = firstPath(doc, id) ?? selectArtifactPath(destination, doc, id, preferred, false, taken);
		taken.add(predicted);
		hubPaths.set(section.source.id, predicted);
		hubs.push({
			section,
			predicted,
			input: {
				id,
				owner_source_id: owner,
				work_item_id: null,
				source_url: section.source.url,
				source_urls: [],
				preferred_path: preferred,
				upstream: new Uint8Array(),
				rendered: new Uint8Array(),
				reuse_local: null,
			},
		});
	}
	const rootArtifact = (notes.get(rootKey) as Note).input.id;
	const completed = new Set<string>();
	let rootNote: string | null = null;
	const noHubs = new Map<string, string>();
	while (notes.size > 0) {
		const key = sortedKeys(notes).find((k) => {
			const edges = graph.get(k);
			return edges === undefined || [...edges].every((e) => completed.has(e) || !notes.has(e));
		});
		if (key === undefined) throw new Error("cyclic publication order");
		const note = notes.get(key) as Note;
		notes.delete(key);
		const observation: Projection = observeNote(note.activity !== null ? { activity: note.activity } : { root: course }, true);
		const map = new Map(links);
		for (const k of blocked.get(key) ?? []) map.delete(k);
		note.input.upstream = render(note, course, note.input.preferred_path, new Map(), noHubs);
		const current = artifact(doc, note.input.id)?.str("path") ?? note.input.preferred_path;
		note.input.rendered = render(note, course, current, map, hubPaths);
		const kind: SemanticKind = note.activity !== null ? "activity" : "root";
		const assessment = assessArtifact(destination, historical, note.input, kind, observation, "ObservedBytes", COMPLETE);
		if ("known" in observation) {
			const versions = artifact(historical, note.input.id)?.aot("versions");
			const v = versions?.at(-1);
			if (versions !== undefined && v !== undefined) {
				const old = tryReason(() =>
					loadObservation(destination, v, note.input.id, note.input.owner_source_id, kind, `version:${versions.length}`),
				);
				if ("ok" in old) {
					for (const r of observation.known.organisation) {
						const before = old.ok.organisation.find((o) => o.source_id === r.source_id);
						if (before !== undefined && before.title !== r.title && !organisation.some((o) => o.source_id === r.source_id)) {
							organisation.push({ source_id: r.source_id, work_item_id: note.input.work_item_id, title: r.title, reason: "title-changed" });
						}
					}
				}
			}
		}
		const upstream = assessment.upstream.verdict;
		note.input.preferred_path = selectArtifactPath(
			destination,
			doc,
			note.input.id,
			note.input.preferred_path,
			upstream === "Changed" || (upstream === "Same" && assessment.rendered_changed),
			new Set(),
		);
		note.input.rendered = render(note, course, note.input.preferred_path, map, hubPaths);
		const result = publishAssessedArtifact(destination, doc, note.input, observation, assessment);
		localChange ||= publishesLocalChange(result.outcome);
		diagnostics.push(...result.diagnostics);
		if (result.path !== null) {
			setWorkPath(doc, note.input.work_item_id, result.path);
			for (const [alias, owner] of aliases) if (owner === key) links.set(alias, result.path);
			if (key === rootKey) rootNote = result.path;
		}
		completed.add(key);
	}
	const rootPath = firstPath(doc, rootArtifact) ?? rootNote ?? `${course.code}.md`;
	for (const hub of hubs) {
		const bytes = Buffer.from(renderSectionHub(course, hub.section, hub.predicted, rootPath, links), "utf8");
		hub.input.upstream = bytes;
		hub.input.rendered = bytes;
		const assessment = assessArtifact(destination, historical, hub.input, "binary", null, "ObservedBytes", COMPLETE);
		const upstream = assessment.upstream.verdict;
		hub.input.preferred_path = selectArtifactPath(
			destination,
			doc,
			hub.input.id,
			hub.input.preferred_path,
			upstream === "Changed" || (upstream === "Same" && assessment.rendered_changed),
			new Set(),
		);
		const result = publishAssessedArtifact(destination, doc, hub.input, null, assessment);
		localChange ||= publishesLocalChange(result.outcome);
		diagnostics.push(...result.diagnostics);
	}
	const knownItems = new Set(entries(historical, "items").map((t) => get(t, "id")));
	localChange ||= entries(doc, "items").some((t) => {
		const id = get(t, "id");
		return id !== undefined && !knownItems.has(id);
	});
	if (localChange) recordLocalUpdate(doc);
	validateMetadata(destination, doc);
	refreshProgress(doc);
	const bytes = Buffer.from(doc.toString(), "utf8");
	if (original === null) publishNew(manifestPath, doc);
	else if (!original.equals(bytes)) {
		try {
			replaceChecked(manifestPath, original, doc);
		} catch (error) {
			throw new Error(`${message(error)}; published files preserved, retry import`);
		}
	}
	for (const change of organisation) {
		diagnostics.push({ source_id: change.source_id, code: "organisation-change", message: `organisation: ${change.title} (${change.reason})` });
	}
	return { manifest: manifestPath, root_note: rootNote, work_items: entries(doc, "items").length, diagnostics, organisation };
}

function fileOutcome(outcome: PublicationOutcome): string {
	switch (outcome) {
		case "Unchanged":
			return "unchanged";
		case "Added":
		case "ContentUpdated":
		case "Recovered":
		case "OrganisationPublished":
			return "downloaded";
		case "Failed":
			return "failed";
		default:
			return "skipped";
	}
}
