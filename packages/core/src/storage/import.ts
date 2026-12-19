// Port of `src/storage/import.rs` (everything but `validate_metadata`, which lives in ./manifest.ts and
// ./validate.ts): imported sections and work items, artifact publication with versions, candidates and
// reviews, and the `.fit-*` baselines. Error texts are the Rust ones; a Rust `Err(String)` is a thrown `Error`.
//
// Every manifest edit goes through `TomlDocument` so the bytes match toml_edit, and every file is published
// with the no-clobber hard link of `publishFile`. A Rust `doc.clone()` + `*doc = provisional` is
// `doc.clone()` + `doc.assign(provisional)`.

import * as fs from "node:fs";
import { collapseBlankLines } from "../import/markdown";
import type { Diagnostic, Section, Source } from "../import/model";
import {
	boundHistory,
	type ContentComparison,
	compareLegacy,
	decodeObservation,
	encodeObservation,
	FORMAT,
	INPUT_LIMIT,
	observationEq,
	type OrganisationBlock,
	type Projection,
	projectLegacy,
	REASON_CODES,
	RefreshFailure,
	SIDECAR_LIMIT,
	type SemanticKind,
	type StudyObservation,
	tryReason,
	type UnknownReason,
	validate,
} from "../import/refresh";
import { hasSyntheticIdSuffix } from "../shared/names";
import { cleanUrl, urlKey } from "../shared/url";
import type { Table, TomlDocument, TomlValue } from "../toml/document";
import { relativeFile } from "./discovery";
import { strip } from "./frontmatter";
import { entries, field, publishFile, replaceFile, validateMetadata } from "./manifest";
import { setField } from "./progress";
import { ensureDir, ioMessage, isNotFound, rustJoin, safePath } from "./workspace";

export { validateMetadata };

/** `import::ContentAuthority`. */
export type ContentAuthority = { kind: "complete" } | { kind: "unverified"; reason: string };
export const COMPLETE: ContentAuthority = { kind: "complete" };
/** `refresh::MaterialProvenance`. */
export type MaterialProvenance = "ObservedBytes" | "RetainedBaseline" | "RetainedIncomplete";

export interface ArtifactInput {
	id: string;
	owner_source_id: string;
	work_item_id: string | null;
	source_url: string;
	source_urls: string[];
	preferred_path: string;
	upstream: Uint8Array;
	rendered: Uint8Array;
	reuse_local: string | null;
}

export type PublicationOutcome =
	| "Unchanged"
	| "Added"
	| "ContentUpdated"
	| "Conflict"
	| "Recovered"
	| "OrganisationPublished"
	| "ComparisonUnverified"
	| "RetainedIncomplete"
	| "Failed";

export interface PublishedArtifact {
	id: string;
	path: string | null;
	diagnostics: Diagnostic[];
	outcome: PublicationOutcome;
	committed_version: number | null;
	previous_path: string | null;
}

export interface ArtifactAssessment {
	upstream: ContentComparison;
	local_edited: boolean | null;
	/** Unedited note differing from its last rendering only by collapsed blank lines: rewrite it in place. */
	format_only?: boolean;
	rendered_changed: boolean;
	local_missing: boolean;
	previous_path: string | null;
	retain_incomplete: boolean;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(b);
const fail = (reason: UnknownReason): never => {
	throw new RefreshFailure(reason);
};
const validId = (id: string): boolean => /^[A-Za-z0-9-]+$/.test(id);
const lastSegment = (id: string): string => id.slice(id.lastIndexOf(":") + 1);

/** `Path::exists`: follows symlinks; any error counts as absent. */
function exists(path: string): boolean {
	try {
		fs.statSync(path);
		return true;
	} catch {
		return false;
	}
}
/** `Path::is_file`. */
function isFile(path: string): boolean {
	try {
		return fs.statSync(path).isFile();
	} catch {
		return false;
	}
}
function readOk(path: string): Buffer | undefined {
	try {
		return fs.readFileSync(path);
	} catch {
		return undefined;
	}
}
function relativeOk(subject: string, path: string): string | undefined {
	try {
		return relativeFile(subject, path);
	} catch {
		return undefined;
	}
}

/** `Path::parent` of a relative `/`-separated path, `""` for a single component (Rust `unwrap_or("")`). */
export function parentOf(path: string): string {
	const trimmed = path.replace(/\/+$/, "");
	const at = trimmed.lastIndexOf("/");
	return at < 0 ? "" : trimmed.slice(0, at).replace(/\/+$/, "");
}
/** Rust `Path::join` for relative paths: an empty base yields `name`. */
export function joinPath(parent: string, name: string): string {
	return rustJoin(parent, name);
}

export function get(t: Table, key: string): string | undefined {
	return t.str(key);
}
export function set(doc: TomlDocument, t: Table, key: string, v: string): void {
	setField(doc, t, key, v);
}

/** The array of tables `doc[key]`, created empty when absent. */
function tables(doc: TomlDocument, key: string): Table[] {
	if (!doc.root.has(key)) doc.ensureCollection(key);
	const found = doc.root.aot(key);
	if (found === undefined) throw new Error(`invalid [[${key}]]`);
	return found;
}
/** The array of tables `t[key]`, created empty when absent. */
function children(t: Table, key: string): Table[] {
	if (!t.has(key)) {
		t.children.set(key, []);
		t.touch(key);
	}
	const found = t.aot(key);
	if (found === undefined) throw new Error(`invalid artifact ${key}`);
	return found;
}

export function artifact(doc: TomlDocument, id: string): Table | undefined {
	return doc.root.aot("artifacts")?.find((t) => get(t, "id") === id);
}

export function artifactForUrl(doc: TomlDocument, owner: string, url: string): Table | undefined {
	const key = urlKey(url);
	return doc.root.aot("artifacts")?.find((t) => {
		if (get(t, "owner_source_id") !== owner) return false;
		const single = get(t, "source_url");
		if (single !== undefined && urlKey(single) === key) return true;
		const many = t.value("source_urls");
		return Array.isArray(many) && many.some((u) => typeof u === "string" && urlKey(u) === key);
	});
}

export function upsertSection(doc: TomlDocument, section: Section, preferredPath: string): string {
	const list = tables(doc, "sections");
	const found = list.find((t) => get(t, "source_id") === section.source.id);
	if (found !== undefined) {
		set(doc, found, "source_title", section.title);
		set(doc, found, "source_url", section.source.url);
		return field(found, "id");
	}
	const extra = section.source.id.startsWith("extra:");
	const crawl = section.source.id.startsWith("crawl:");
	const web = extra || crawl || section.source.id.startsWith("web:");
	const taken = (id: string): boolean => list.some((t) => get(t, "id") === id);
	let id: string;
	if (web) {
		const prefix = section.source.id.includes("::page-section:")
			? "page-section"
			: crawl
				? "crawl-section"
				: extra
					? "extra-section"
					: "web-section";
		let n = 1;
		while (taken(`${prefix}-${n}`)) n++;
		id = `${prefix}-${n}`;
	} else {
		id = `moodle-section-${lastSegment(section.source.id)}`;
	}
	while (taken(id)) id += "-2";
	let path = preferredPath;
	if (list.some((t) => get(t, "path") === path)) {
		path = `${path}-${web ? id : lastSegment(section.source.id)}`;
	}
	doc.pushTable(doc.root, "sections", [
		["id", id],
		["title", section.title],
		["source_title", section.title],
		["source_id", section.source.id],
		["source_url", section.source.url],
		["path", path],
	]);
	return id;
}

export function upsertWork(doc: TomlDocument, source: Source, sectionId: string, title: string, kind: string, path: string | null): string {
	if (!entries(doc, "sections").some((t) => get(t, "id") === sectionId)) throw new Error("unknown import section");
	const list = tables(doc, "items");
	const matches = list
		.map((t, i) => [t, i] as const)
		.filter(([t]) => get(t, "source_id") === source.id || (get(t, "source_id") === undefined && path !== null && get(t, "path") === path))
		.map(([, i]) => i);
	if (matches.length > 1) throw new Error("ambiguous imported work association");
	const index = matches[0];
	if (index !== undefined) {
		const t = list[index] as Table;
		const personal = get(t, "title");
		if (personal === undefined) throw new Error("item missing title");
		const titleTaken = (candidate: string): boolean =>
			list.some((other, i) => i !== index && get(other, "section") === sectionId && get(other, "title") === candidate);
		if (source.id.startsWith("crawl:") && hasSyntheticIdSuffix(personal) && !hasSyntheticIdSuffix(title)) {
			let upgraded = title;
			if (titleTaken(upgraded)) {
				let n = 2;
				while (titleTaken(`${title} (${n})`)) n++;
				upgraded = `${title} (${n})`;
			}
			set(doc, t, "title", upgraded);
		} else if (titleTaken(personal)) {
			throw new Error("imported item title conflicts in new section");
		}
		set(doc, t, "source_id", source.id);
		set(doc, t, "source_url", source.url);
		set(doc, t, "source_title", title);
		// Personal titles/kinds/state remain authoritative; source_title is informational.
		set(doc, t, "section", sectionId);
		if (path !== null) set(doc, t, "path", path);
		return field(t, "id");
	}
	const taken = (id: string): boolean => list.some((t) => get(t, "id") === id);
	const first = (make: (n: number) => string): string => {
		let n = 1;
		while (taken(make(n))) n++;
		return make(n);
	};
	let id: string;
	if (source.id.startsWith("web:") || source.id.startsWith("extra:") || source.id.startsWith("crawl:")) {
		const isExtra = source.id.startsWith("extra:");
		const isCrawl = source.id.startsWith("crawl:");
		const isFile = source.id.includes("::file:");
		const prefix = isCrawl
			? isFile
				? "crawl-file"
				: "crawl-page"
			: isExtra
				? isFile
					? "extra-file"
					: "extra-page"
				: isFile
					? "web-file"
					: "web-page";
		id = first((n) => `${prefix}-${n}`);
	} else if (source.id.includes(":file:")) {
		id = first((n) => `moodle-file-${n}`);
	} else {
		const base = `moodle-cm-${lastSegment(source.id)}`;
		id = first((n) => (n === 1 ? base : `${base}-${n}`));
	}
	let label = title;
	const titleTaken = (candidate: string): boolean =>
		list.some((t) => get(t, "section") === sectionId && get(t, "title") === candidate);
	if (titleTaken(label)) {
		if (source.id.startsWith("crawl:")) {
			let n = 2;
			while (titleTaken(`${title} (${n})`)) n++;
			label = `${title} (${n})`;
		} else {
			label = `${title} (${id})`;
		}
	}
	const row: [string, TomlValue][] = [
		["id", id],
		["section", sectionId],
		["title", label],
		["kind", kind],
		["source_id", source.id],
		["source_url", source.url],
		["source_title", title],
		["done", false],
	];
	if (path !== null) row.push(["path", path]);
	doc.pushTable(doc.root, "items", row);
	return id;
}

/** `fs::metadata(path).is_file()`, absent as `false`, other failures as errors. */
function regular(subject: string, path: string): boolean {
	const full = relativeFile(subject, path);
	try {
		return fs.statSync(full).isFile();
	} catch (error) {
		if (isNotFound(error)) return false;
		throw new Error(ioMessage(error));
	}
}
const regularOr = (subject: string, path: string): boolean => {
	try {
		return regular(subject, path);
	} catch {
		return false;
	}
};

/** Rust `Path::file_stem` / `Path::extension` of the last component. */
export function stemAndExt(name: string): [string, string | undefined] {
	if (name === "..") return [name, undefined];
	const at = name.lastIndexOf(".");
	if (at <= 0) return [name, undefined];
	return [name.slice(0, at), name.slice(at + 1)];
}

export function selectArtifactPath(
	subject: string,
	doc: TomlDocument,
	id: string,
	preferred: string,
	needsVersion: boolean,
	reserved: ReadonlySet<string>,
): string {
	relativeFile(subject, preferred);
	const current = artifact(doc, id)?.str("path");
	if (current !== undefined && !needsVersion) return current;
	const trimmed = preferred.replace(/\/+$/, "");
	const name = trimmed.slice(trimmed.lastIndexOf("/") + 1);
	if (name === "" || name === "." || name === "..") throw new Error("invalid artifact filename");
	const parent = parentOf(preferred);
	const [stem, extension] = stemAndExt(name);
	const ext = extension === undefined ? "" : `.${extension}`;
	for (let n = 1; n < 10000; n++) {
		const candidate = joinPath(parent, n === 1 ? `${stem}${ext}` : `${stem}-${n}${ext}`);
		const full = relativeFile(subject, candidate);
		const historical = needsVersion && current === candidate;
		if (!exists(full) && !reserved.has(candidate) && !historical) return candidate;
	}
	throw new Error("too many artifact name collisions");
}

function latest(t: Table): Table | undefined {
	return t.aot("versions")?.at(-1);
}

export function artifactUnchanged(subject: string, doc: TomlDocument, i: ArtifactInput): boolean {
	const t = artifact(doc, i.id);
	const v = t === undefined ? undefined : latest(t);
	if (v === undefined) return false;
	return (
		[
			["source_baseline", i.upstream],
			["rendered_baseline", i.rendered],
		] as const
	).every(([key, bytes]) => {
		const p = get(v, key);
		const full = p === undefined ? undefined : relativeOk(subject, p);
		const old = full === undefined ? undefined : readOk(full);
		return old !== undefined && same(old, bytes);
	});
}

/**
 * Removes artifact `id`, its work item, its file and baselines when nothing of the user's is in them: the item has
 * no progress (`done`, `rating`, `subtasks`), the artifact has one version and no reviews or candidates, and its file
 * is absent or still equals its recorded baseline. Returns whether it was removed; otherwise nothing changes.
 */
export function retireUnchanged(subject: string, doc: TomlDocument, id: string): boolean {
	const found = artifact(doc, id);
	if (found === undefined) return false;
	const item = get(found, "work_item_id");
	if (item !== undefined) {
		const busy = entries(doc, "items")
			.filter((t) => get(t, "id") === item)
			.slice(0, 1)
			.some((t) => t.bool("done") === true || t.has("rating") || t.has("subtasks"));
		const shared = entries(doc, "artifacts").some((t) => get(t, "id") !== id && get(t, "work_item_id") === item);
		if (busy || shared) return false;
	}
	const versions = found.aot("versions") ?? [];
	if (found.has("reviews") || found.has("candidates") || versions.length > 1) return false;
	const files: string[] = [];
	const path = get(found, "path");
	if (path !== undefined) {
		const full = relativeFile(subject, path);
		if (isFile(full)) {
			const last = versions.at(-1);
			const rendered = last === undefined ? undefined : get(last, "rendered_baseline");
			const baselinePath = rendered === undefined ? undefined : relativeOk(subject, rendered);
			const baseline = baselinePath === undefined ? undefined : readOk(baselinePath);
			const current = readOk(full);
			if (baseline === undefined || current === undefined || !current.equals(baseline)) return false;
		}
		files.push(full);
	}
	for (const v of versions) {
		for (const key of ["source_baseline", "rendered_baseline"]) {
			const p = get(v, key);
			if (p !== undefined) files.push(relativeFile(subject, p));
		}
	}
	for (const file of files) {
		try {
			fs.unlinkSync(file);
		} catch (error) {
			if (!isNotFound(error)) throw new Error(`${file}: remove failed: ${ioMessage(error)}`);
		}
	}
	if (item !== undefined) {
		for (const t of tables(doc, "items").filter((t) => get(t, "id") === item)) doc.removeTable(doc.root, "items", t);
	}
	for (const t of tables(doc, "artifacts").filter((t) => get(t, "id") === id)) doc.removeTable(doc.root, "artifacts", t);
	return true;
}

/** The artifact row `i.id`, appended empty when missing. */
function artifactRow(doc: TomlDocument, id: string): Table {
	const found = tables(doc, "artifacts").find((t) => get(t, "id") === id);
	return found ?? doc.pushTable(doc.root, "artifacts", []);
}

export function recordFailure(doc: TomlDocument, i: ArtifactInput, status: string, text: string): void {
	const t = artifactRow(doc, i.id);
	set(doc, t, "id", i.id);
	set(doc, t, "owner_source_id", i.owner_source_id);
	set(doc, t, "source_url", i.source_url);
	if (i.work_item_id !== null) set(doc, t, "work_item_id", i.work_item_id);
	mergeAliases(doc, t, i.source_urls);
	set(doc, t, "status", status);
	set(doc, t, "diagnostic", text);
}

export function publishArtifact(subject: string, doc: TomlDocument, i: ArtifactInput): PublishedArtifact {
	return publishBytesArtifact(subject, doc, i, false);
}

/** Rust `PathBuf` equality: equal components (repeated and `.` separators do not count). */
function samePath(a: string, b: string): boolean {
	const parts = (p: string): string => {
		const root = p.startsWith("/");
		const segments = p.split("/").filter((s, n) => s !== "" && (s !== "." || n === 0));
		return `${root ? "/" : ""}${segments.join("/")}`;
	};
	return parts(a) === parts(b);
}

/** `inPlace`: a new version rewrites the current file instead of taking a new path (`ArtifactAssessment.format_only`). */
function publishBytesArtifact(subject: string, doc: TomlDocument, i: ArtifactInput, forceVersion: boolean, inPlace = false): PublishedArtifact {
	relativeFile(subject, i.preferred_path);
	if (i.id === "" || !validId(i.id)) throw new Error("invalid artifact ID");
	const unchanged = !forceVersion && artifactUnchanged(subject, doc, i);
	const current = artifact(doc, i.id)?.str("path") ?? null;
	const status = i.reuse_local !== null ? "local" : "generated";
	if (unchanged && current !== null && regularOr(subject, current)) {
		const t = tables(doc, "artifacts").find((t) => get(t, "id") === i.id) as Table;
		mergeAliases(doc, t, i.source_urls);
		const old = get(t, "status");
		if (old !== "local" && old !== "generated") set(doc, t, "status", status);
		doc.remove(t, "diagnostic");
		return { id: i.id, path: current, diagnostics: [], outcome: "Unchanged", committed_version: null, previous_path: current };
	}
	const reuse = i.reuse_local !== null && samePath(i.reuse_local, rustJoin(subject, i.preferred_path)) && current === null;
	let path: string;
	let rewrite = false;
	if (reuse) {
		const local = i.reuse_local as string;
		safePath(local);
		let bytes: Buffer;
		try {
			bytes = fs.readFileSync(local);
		} catch (error) {
			throw new Error(ioMessage(error));
		}
		if (!same(bytes, i.rendered)) throw new Error("local file changed during import");
		path = i.preferred_path;
	} else if (inPlace && current !== null && regularOr(subject, current)) {
		path = current;
		rewrite = true;
	} else {
		path = selectArtifactPath(subject, doc, i.id, i.preferred_path, !unchanged, new Set());
	}
	const full = relativeFile(subject, path);
	ensureDir(parentOf(full) || "/");
	const provisional = doc.clone();
	try {
		if (!reuse && !rewrite) publishFile(full, i.rendered);
		const t = artifactRow(provisional, i.id);
		if (!unchanged) {
			let n = (t.aot("versions")?.length ?? 0) + 1;
			const parent = parentOf(path);
			let up: string;
			let render: string;
			for (;;) {
				up = joinPath(parent, `.fit-upstream-${i.id}-${n}.bin`);
				render = same(i.upstream, i.rendered) ? up : joinPath(parent, `.fit-rendered-${i.id}-${n}.bin`);
				if (!exists(relativeFile(subject, up)) && !exists(relativeFile(subject, render))) break;
				n += 1;
			}
			publishFile(relativeFile(subject, up), i.upstream);
			if (render !== up) publishFile(relativeFile(subject, render), i.rendered);
			if (t.has("versions") && t.aot("versions") === undefined) throw new Error("invalid artifact versions");
			provisional.pushTable(t, "versions", [
				["path", path],
				["source_baseline", up],
				["rendered_baseline", render],
			]);
		}
		set(provisional, t, "id", i.id);
		set(provisional, t, "owner_source_id", i.owner_source_id);
		set(provisional, t, "source_url", i.source_url);
		set(provisional, t, "path", path);
		set(provisional, t, "status", status);
		if (i.work_item_id !== null) set(provisional, t, "work_item_id", i.work_item_id);
		mergeAliases(provisional, t, i.source_urls);
		provisional.remove(t, "diagnostic");
		// Last, so a failure above leaves the note as it was.
		if (rewrite) replaceFile(full, i.rendered);
	} catch (error) {
		recordFailure(doc, i, "failed", "artifact publication failed; preserve files and retry");
		return {
			id: i.id,
			path: current !== null && regularOr(subject, current) ? current : null,
			outcome: "Failed",
			committed_version: null,
			previous_path: current,
			diagnostics: [{ source_id: i.owner_source_id, code: "publication-failed", message: message(error) }],
		};
	}
	doc.assign(provisional);
	return {
		id: i.id,
		path,
		diagnostics: [],
		outcome: current === null ? "Added" : "Recovered",
		committed_version: artifact(doc, i.id)?.aot("versions")?.length ?? null,
		previous_path: current,
	};
}

function readBaseline(subject: string, row: Table, key: string, max: number | null): Buffer {
	const path = get(row, key);
	if (path === undefined) fail("MissingHistory");
	const full = relativeOk(subject, path as string);
	if (full === undefined) fail("CorruptHistory");
	try {
		return readRegular(full as string, max);
	} catch (error) {
		return fail(message(error) === "material-size-limit" ? "ResourceLimit" : "MissingHistory");
	}
}
const boundedBaseline = (subject: string, row: Table, key: string, max: number): Buffer => readBaseline(subject, row, key, max);
const baselineOk = (f: () => Buffer): Buffer | undefined => {
	const r = tryReason(f);
	return "ok" in r ? r.ok : undefined;
};

/** Throws `RefreshFailure` with the reason the observation cannot be trusted. */
export function loadObservation(
	subject: string,
	row: Table,
	artifactId: string,
	owner: string,
	kind: SemanticKind,
	publication: string,
): StudyObservation {
	const format = get(row, "semantic_format");
	if (format === undefined) fail("MissingHistory");
	if (format !== FORMAT) fail("UnsupportedFormat");
	if (get(row, "semantic_kind") !== kind) fail("ForeignEvidence");
	const bytes = boundedBaseline(subject, row, "semantic_baseline", SIDECAR_LIMIT);
	return decodeObservation(bytes, artifactId, owner, kind, publication);
}

function organisationEq(a: readonly OrganisationBlock[], b: readonly OrganisationBlock[]): boolean {
	return (
		a.length === b.length &&
		a.every((x, n) => {
			const y = b[n] as OrganisationBlock;
			return x.source_id === y.source_id && x.title === y.title && x.section_id === y.section_id && x.position === y.position;
		})
	);
}

const SAME: ContentComparison = { verdict: "Same" };
const CHANGED: ContentComparison = { verdict: "Changed" };

export function assessArtifact(
	subject: string,
	doc: TomlDocument,
	input: ArtifactInput,
	kind: SemanticKind,
	incoming: Projection | null,
	provenance: MaterialProvenance,
	authority: ContentAuthority,
): ArtifactAssessment {
	validateMetadata(subject, doc);
	if (input.id === "" || input.id.length > 4096 || !validId(input.id)) throw new Error("invalid artifact ID");
	for (const url of [input.source_url, ...input.source_urls]) {
		if (cleanUrl(url, url) !== url) throw new Error("unsafe artifact source URL");
	}
	relativeFile(subject, input.preferred_path);
	const old = artifact(doc, input.id);
	if (old !== undefined && get(old, "owner_source_id") !== input.owner_source_id) throw new Error("artifact owner changed");
	const previousPath = old?.str("path") ?? null;
	const version = old === undefined ? undefined : latest(old);
	const localMissing = previousPath === null ? true : !regular(subject, previousPath);
	const byteLimit = kind === "binary" ? null : SIDECAR_LIMIT;
	const renderedBaseline = version === undefined ? undefined : baselineOk(() => readBaseline(subject, version, "rendered_baseline", byteLimit));
	let localEdited: boolean | null;
	if (renderedBaseline === undefined) localEdited = null;
	else if (localMissing) localEdited = false;
	else {
		const full = previousPath === null ? undefined : relativeOk(subject, previousPath);
		let local: Buffer | undefined;
		if (full !== undefined) {
			try {
				local = readRegular(full, byteLimit);
			} catch {
				local = undefined;
			}
		}
		// fpt_* frontmatter projections are derived study state, not local edits.
		localEdited = local === undefined ? null : !strip(local).equals(strip(renderedBaseline));
	}
	let renderedChanged = renderedBaseline === undefined || !same(renderedBaseline, input.rendered);
	const observed = provenance === "ObservedBytes" && authority.kind === "complete";
	const retainIncomplete = version !== undefined && !observed;
	const versionCount = old?.aot("versions")?.length ?? 0;
	const compare = (): ContentComparison => {
		if (!observed) fail("IncompleteContent");
		// A first copy has nothing local to protect: publish it even when its study content cannot be observed.
		if (version === undefined && localMissing && (incoming === null || "unknown" in incoming)) return CHANGED;
		let now: StudyObservation | null = null;
		if (kind !== "binary") {
			if (incoming === null) fail("IncompleteContent");
			else if ("unknown" in incoming) fail(incoming.unknown);
			else {
				const reason = validate(incoming.known);
				if (reason !== null) fail(reason);
				if (incoming.known.kind !== kind || incoming.known.owner_source_id !== input.owner_source_id) fail("ForeignEvidence");
				now = incoming.known;
			}
		}
		if (version === undefined) return CHANGED;
		if (get(version, "content_authority") === "unverified") fail("IncompleteContent");
		if (kind === "binary") {
			const bytes = readBaseline(subject, version, "source_baseline", null);
			return same(bytes, input.upstream) ? SAME : CHANGED;
		}
		const observation = now as StudyObservation;
		if (version.has("semantic_format") && get(version, "semantic_format") !== "study-v1") {
			const historical = loadObservation(subject, version, input.id, input.owner_source_id, kind, `version:${versionCount}`);
			const bytes = boundedBaseline(subject, version, "source_baseline", SIDECAR_LIMIT);
			const proof = boundHistory(bytes, historical);
			return compareLegacy(projectLegacy(bytes, kind, input.owner_source_id, proof), observation);
		}
		const bytes = boundedBaseline(subject, version, "source_baseline", INPUT_LIMIT);
		return compareLegacy(projectLegacy(bytes, kind, input.owner_source_id, null), observation);
	};
	const result = tryReason(compare);
	const upstream: ContentComparison = "ok" in result ? result.ok : { verdict: "Unknown", reason: result.err };
	if (upstream.verdict === "Same" && kind !== "binary" && renderedChanged && version !== undefined && incoming !== null && "known" in incoming) {
		const now = incoming.known;
		const historical = tryReason(() => loadObservation(subject, version, input.id, input.owner_source_id, kind, `version:${versionCount}`));
		const organisationChanged = "ok" in historical && !organisationEq(historical.ok.organisation, now.organisation);
		const source = baselineOk(() => boundedBaseline(subject, version, "source_baseline", INPUT_LIMIT));
		const sameSource = source !== undefined && same(source, input.upstream);
		// Changed display decoration is not a new source revision. A relink with the same source, or observed
		// organisation change, is separate.
		if (!organisationChanged && !sameSource) renderedChanged = false;
	}
	// Only blank lines differ from the last rendering (a note written before they were collapsed): no new content. An
	// unedited note is rewritten in place; an edited one stays as the user left it, without a review.
	if (version !== undefined && !localMissing && renderedBaseline !== undefined && (previousPath ?? "").toLowerCase().endsWith(".md")) {
		const collapsed = (bytes: Buffer): Buffer => Buffer.from(collapseBlankLines(bytes.toString("utf8")), "utf8");
		const source = kind === "binary" ? baselineOk(() => readBaseline(subject, version, "source_baseline", byteLimit)) : undefined;
		const sameContent = kind === "binary" ? source !== undefined && same(collapsed(source), input.upstream) : upstream.verdict === "Same";
		if (sameContent && !same(renderedBaseline, input.rendered) && same(collapsed(renderedBaseline), input.rendered)) {
			const rewrite = localEdited === false;
			return {
				upstream: SAME,
				local_edited: localEdited,
				rendered_changed: rewrite,
				local_missing: localMissing,
				previous_path: previousPath,
				retain_incomplete: retainIncomplete,
				format_only: rewrite,
			};
		}
	}
	return {
		upstream,
		local_edited: localEdited,
		rendered_changed: renderedChanged,
		local_missing: localMissing,
		previous_path: previousPath,
		retain_incomplete: retainIncomplete,
	};
}

/** The artifact row of `i`, created as `unavailable` with its identity when missing. */
function artifactMut(doc: TomlDocument, i: ArtifactInput): Table {
	const t = artifactRow(doc, i.id);
	if (get(t, "id") === undefined) {
		set(doc, t, "id", i.id);
		set(doc, t, "owner_source_id", i.owner_source_id);
		set(doc, t, "source_url", i.source_url);
		set(doc, t, "status", "unavailable");
		if (i.work_item_id !== null) set(doc, t, "work_item_id", i.work_item_id);
	}
	return t;
}

/** Writes the semantic sidecar for a row stored at `rowPath`; returns the fields to record on that row. */
function immutableSemantics(subject: string, rowPath: string, i: ArtifactInput, o: StudyObservation, publication: string): [string, string][] {
	if (o.owner_source_id !== i.owner_source_id) throw new Error("foreign semantic owner");
	let bytes: Uint8Array;
	try {
		bytes = encodeObservation(o, i.id, publication);
	} catch (error) {
		if (error instanceof RefreshFailure) throw new Error(REASON_CODES[error.reason]);
		throw error;
	}
	const parent = parentOf(rowPath);
	let path: string | undefined;
	for (let n = 1; n < 10000 && path === undefined; n++) {
		const candidate = joinPath(parent, `.fit-semantic-${i.id}-${n}.bin`);
		const full = relativeOk(subject, candidate);
		if (full !== undefined && !exists(full)) path = candidate;
	}
	if (path === undefined) throw new Error("semantic baseline collisions");
	publishFile(relativeFile(subject, path), bytes);
	return [
		["semantic_format", FORMAT],
		["semantic_kind", o.kind],
		["semantic_baseline", path],
	];
}

function retainedResult(
	subject: string,
	i: ArtifactInput,
	a: ArtifactAssessment,
	outcome: PublicationOutcome,
	diagnostics: Diagnostic[],
): PublishedArtifact {
	return {
		id: i.id,
		path: a.previous_path !== null && regularOr(subject, a.previous_path) ? a.previous_path : null,
		diagnostics,
		outcome,
		committed_version: null,
		previous_path: a.previous_path,
	};
}

export function publishAssessedArtifact(
	subject: string,
	doc: TomlDocument,
	i: ArtifactInput,
	incoming: Projection | null,
	assessment: ArtifactAssessment,
): PublishedArtifact {
	validateMetadata(subject, doc);
	const old = artifact(doc, i.id);
	const oldVersions = old?.aot("versions")?.length ?? 0;
	let comparison = assessment.upstream;
	if (comparison.verdict === "Changed" && oldVersions > 0 && assessment.local_edited === null) {
		comparison = { verdict: "Unknown", reason: "MissingHistory" };
	}
	if (assessment.retain_incomplete) {
		return retainedResult(subject, i, assessment, "RetainedIncomplete", [
			{ source_id: i.owner_source_id, code: "incomplete-content", message: "incomplete content; retained successful artifact" },
		]);
	}
	const known = incoming !== null && "known" in incoming ? incoming.known : null;
	const publicationFailed = (error: unknown): PublishedArtifact =>
		retainedResult(subject, i, assessment, "Failed", [{ source_id: i.owner_source_id, code: "publication-failed", message: message(error) }]);
	if (comparison.verdict === "Unknown") {
		const code = REASON_CODES[comparison.reason];
		const provisional = doc.clone();
		const t = artifactMut(provisional, i);
		set(provisional, t, "comparison_status", "unverified");
		set(provisional, t, "comparison_reason", code);
		const latestCandidate = t.aot("candidates")?.at(-1);
		const sizeOf = (bytes: Uint8Array): number => Math.max(bytes.length, SIDECAR_LIMIT);
		const sameBaselines = (row: Table): boolean => {
			const up = baselineOk(() => boundedBaseline(subject, row, "source_baseline", sizeOf(i.upstream)));
			if (up === undefined || !same(up, i.upstream)) return false;
			const rendered = baselineOk(() => boundedBaseline(subject, row, "rendered_baseline", sizeOf(i.rendered)));
			return rendered !== undefined && same(rendered, i.rendered);
		};
		const equal =
			latestCandidate !== undefined &&
			sameBaselines(latestCandidate) &&
			(known !== null
				? (() => {
						const cid = get(latestCandidate, "id");
						if (cid === undefined) return false;
						const r = tryReason(() => loadObservation(subject, latestCandidate, i.id, i.owner_source_id, known.kind, `candidate:${cid}`));
						return "ok" in r && observationEq(r.ok, known);
					})()
				: !latestCandidate.has("semantic_baseline"));
		const previousVersion = old === undefined ? undefined : latest(old);
		const exactLegacy = latestCandidate === undefined && previousVersion !== undefined && sameBaselines(previousVersion);
		if (!equal && !exactLegacy) {
			const n = (t.aot("candidates")?.length ?? 0) + 1;
			const cid = `candidate-${n}`;
			const row: [string, string][] = [
				["id", cid],
				["reason", code],
			];
			const parent = parentOf(assessment.previous_path ?? i.preferred_path);
			let sequence = n;
			let paths: [string, string, string];
			for (;;) {
				const file = (prefix: string, ext: string): string => joinPath(parent, `.fit-${prefix}-${i.id}-${sequence}.${ext}`);
				paths = [file("candidate", "md"), file("candidate-upstream", "bin"), file("candidate-rendered", "bin")];
				if (paths.every((p) => {
					const full = relativeOk(subject, p);
					return full !== undefined && !exists(full);
				})) {
					break;
				}
				sequence += 1;
				if (sequence >= 10000) throw new Error("candidate collisions");
			}
			const [path, up, render] = paths;
			try {
				const full = relativeFile(subject, path);
				ensureDir(parentOf(full) || "/");
				publishFile(full, i.rendered);
				publishFile(relativeFile(subject, up), i.upstream);
				publishFile(relativeFile(subject, render), i.rendered);
				row.push(["path", path], ["source_baseline", up], ["rendered_baseline", render]);
				if (known !== null) row.push(...immutableSemantics(subject, path, i, known, `candidate:${cid}`));
			} catch (error) {
				return publicationFailed(error);
			}
			children(t, "candidates");
			provisional.pushTable(t, "candidates", row);
		}
		doc.assign(provisional);
		return retainedResult(subject, i, assessment, "ComparisonUnverified", [
			{ source_id: i.owner_source_id, code: "comparison-unverified", message: `comparison-unverified: ${code}` },
		]);
	}
	if (comparison.verdict === "Same" && !assessment.rendered_changed && !assessment.local_missing) {
		const t = artifactMut(doc, i);
		mergeAliases(doc, t, i.source_urls);
		doc.remove(t, "diagnostic");
		const status = get(t, "status");
		if (status !== "local" && status !== "generated") set(doc, t, "status", i.reuse_local !== null ? "local" : "generated");
		doc.remove(t, "comparison_status");
		doc.remove(t, "comparison_reason");
		return retainedResult(subject, i, assessment, "Unchanged", []);
	}
	// A note written before the blank-line collapse: rewritten where it is instead of getting a second copy.
	const inPlace = assessment.format_only === true && !assessment.local_missing;
	const provisional = doc.clone();
	const force = comparison.verdict === "Changed" || assessment.rendered_changed;
	const published = publishBytesArtifact(subject, provisional, i, force, inPlace);
	if (published.outcome === "Failed") return published;
	let t = artifactMut(provisional, i);
	const n = t.aot("versions")?.length ?? 0;
	if (n > oldVersions) {
		const v = children(t, "versions")[n - 1] as Table;
		try {
			if (known !== null) {
				for (const [key, value] of immutableSemantics(subject, field(v, "path"), i, known, `version:${n}`)) set(provisional, v, key, value);
			}
		} catch (error) {
			return publicationFailed(error);
		}
		if (comparison.verdict === "Changed" && oldVersions > 0) {
			const prev = latest(old as Table) as Table;
			const reviews = children(t, "reviews");
			const conflict = assessment.local_edited === true;
			if (assessment.previous_path === null || published.path === null) throw new Error("review without local or incoming path");
			const review: [string, TomlValue][] = [
				["id", `review-${reviews.length + 1}`],
				["kind", conflict ? "conflict" : "update"],
				["state", "pending"],
				["previous_version", BigInt(oldVersions)],
				["published_version", BigInt(n)],
				["local_path", assessment.previous_path],
				["incoming_path", published.path],
				["previous_source_baseline", field(prev, "source_baseline")],
				["previous_rendered_baseline", field(prev, "rendered_baseline")],
				["reason", conflict ? "upstream-changed-local-edited" : "upstream-content-changed"],
			];
			const previousSemantic = get(prev, "semantic_baseline");
			if (previousSemantic !== undefined) review.push(["previous_semantic_baseline", previousSemantic]);
			const newSemantic = children(t, "versions")[n - 1]?.str("semantic_baseline");
			if (newSemantic !== undefined) review.push(["new_semantic_baseline", newSemantic]);
			provisional.pushTable(t, "reviews", review);
			published.outcome = conflict ? "Conflict" : "ContentUpdated";
		} else {
			published.outcome = oldVersions === 0 ? "Added" : "OrganisationPublished";
		}
		published.committed_version = n;
	}
	t = artifactMut(provisional, i);
	provisional.remove(t, "comparison_status");
	provisional.remove(t, "comparison_reason");
	doc.assign(provisional);
	return published;
}

/** Records `url` as another source URL of the artifact stored at `path`; false when no artifact is stored there. */
export function addArtifactAlias(doc: TomlDocument, path: string, url: string): boolean {
	const t = tables(doc, "artifacts").find((t) => get(t, "path") === path);
	if (t === undefined) return false;
	mergeAliases(doc, t, [url]);
	return true;
}

function mergeAliases(doc: TomlDocument, t: Table, incoming: readonly string[]): void {
	const old = t.value("source_urls");
	const oldStrings = Array.isArray(old) ? old.filter((u): u is string => typeof u === "string") : [];
	const urls = [...oldStrings];
	for (const url of incoming) if (!urls.includes(url)) urls.push(url);
	if (Array.isArray(old) && oldStrings.length === urls.length) return;
	setField(doc, t, "source_urls", urls as unknown as string);
}

/** Paths of the latest version's source and rendered baselines. */
export function artifactBaselinePaths(subject: string, t: Table): [string, string] | null {
	const v = latest(t);
	if (v === undefined) return null;
	const source = get(v, "source_baseline");
	const rendered = get(v, "rendered_baseline");
	if (source === undefined || rendered === undefined) return null;
	const a = relativeOk(subject, source);
	const b = relativeOk(subject, rendered);
	return a === undefined || b === undefined ? null : [a, b];
}

/** Source of bytes for `readSized`: `read` returns the count read into `target` at `offset`, 0 at end. */
export interface ByteReader {
	read(target: Uint8Array, offset: number, length: number): number;
}

/** A regular file read whole, refusing symlinks, other file types, sizes above `max` and files that change size. */
export function readRegular(path: string, max: number | null): Buffer {
	safePath(path);
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(path);
	} catch {
		throw new Error("material-read-failed");
	}
	if (!stat.isFile()) throw new Error("material-not-regular");
	let fd: number;
	try {
		fd = fs.openSync(path, "r");
	} catch {
		throw new Error("material-read-failed");
	}
	try {
		let size: number;
		try {
			const opened = fs.fstatSync(fd);
			if (!opened.isFile()) throw new Error("material-not-regular");
			size = opened.size;
		} catch (error) {
			if (message(error) === "material-not-regular") throw error;
			throw new Error("material-read-failed");
		}
		return readSized({ read: (target, offset, length) => fs.readSync(fd, target, offset, length, null) }, size, max);
	} finally {
		fs.closeSync(fd);
	}
}

/** Exactly `size` bytes from `reader`; one byte more or fewer is `saved-source-changed`. */
export function readSized(reader: ByteReader, size: number, max: number | null): Buffer {
	if ((max !== null && size > max) || size > Number.MAX_SAFE_INTEGER) throw new Error("material-size-limit");
	let bytes: Buffer;
	try {
		bytes = Buffer.allocUnsafe(size);
	} catch {
		throw new Error("material-allocation-failed");
	}
	let filled = 0;
	try {
		while (filled < size) {
			const n = reader.read(bytes, filled, size - filled);
			if (n === 0) break;
			filled += n;
		}
		if (filled === size && reader.read(Buffer.alloc(1), 0, 1) > 0) filled += 1;
	} catch {
		throw new Error("material-read-failed");
	}
	if (filled !== size) throw new Error("saved-source-changed");
	return bytes;
}

/** Outcomes that put new or changed material on disk for the user to study. */
export function publishesLocalChange(outcome: PublicationOutcome): boolean {
	return outcome === "Added" || outcome === "ContentUpdated" || outcome === "Recovered" || outcome === "OrganisationPublished";
}

/** Records the current UTC time as `[sync].last_local_update`, keeping existing formatting. */
export function recordLocalUpdate(doc: TomlDocument, nowSeconds: number = Math.floor(Date.now() / 1000)): void {
	if (!doc.root.has("sync")) doc.setTable(doc.root, "sync");
	const sync = doc.root.table("sync");
	if (sync === undefined) throw new Error("invalid [sync] table");
	set(doc, sync, "last_local_update", utcTimestamp(nowSeconds));
}

const div = (a: number, b: number): number => Math.floor(a / b);
const pad = (n: number, width: number): string => String(n).padStart(width, "0");

/** `YYYY-MM-DDTHH:MM:SSZ` for Unix seconds (civil-from-days, proleptic Gregorian). */
export function utcTimestamp(secs: number): string {
	const days = div(secs, 86400);
	const rem = secs - days * 86400;
	const z = days + 719_468;
	const era = div(z, 146_097);
	const doe = z - era * 146_097;
	const yoe = Math.trunc((doe - Math.trunc(doe / 1460) + Math.trunc(doe / 36_524) - Math.trunc(doe / 146_096)) / 365);
	const doy = doe - (365 * yoe + Math.trunc(yoe / 4) - Math.trunc(yoe / 100));
	const mp = Math.trunc((5 * doy + 2) / 153);
	const day = doy - Math.trunc((153 * mp + 2) / 5) + 1;
	const month = mp < 10 ? mp + 3 : mp - 9;
	const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
	return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}T${pad(Math.trunc(rem / 3600), 2)}:${pad(Math.trunc((rem % 3600) / 60), 2)}:${pad(rem % 60, 2)}Z`;
}
