// `adopt`: index an existing folder into a subject manifest without touching user files.
//
// Plan mode reads the folder and reports what would be added. Apply mode performs the same
// computation and then makes exactly one write: it creates `<CODE>.toml`, or appends sections
// and items to the existing one. Existing manifest content (items, ratings, completion) is
// never modified, so a repeated apply is a no-op.

import * as fs from "node:fs";
import * as nodePath from "node:path";
import { setImmediate } from "node:timers/promises";
import type { AdoptItem, AdoptNeed, AdoptResult, AdoptSection, AdoptSkipped } from "../contract";
import type { TomlDocument } from "../toml/document";
import {
	type AdoptHooks,
	cancelledError,
	countEvent,
	ensureSection,
	existingCounts,
	findManifest,
	type Found,
	GENERAL,
	infer,
	natural,
	phaseEvent,
	refuseDuplicateCode,
	sha256Hex,
	splitName,
	stemExt,
	type Walk,
	walkDir,
} from "./adopt-scan";
import { addItem, ItemIndex } from "./edit";
import { trackedPaths } from "./discovery";
import { entries, load, newSubject, publishNew, replaceChecked } from "./manifest";
import { refreshProgress } from "./progress";
import { checkCode, comparePaths, isCode, rustJoin, safePath, semesterParts } from "./workspace";

export type { AdoptHooks } from "./adopt-scan";

/** `baseSha256` value that means "the folder had no manifest when it was planned". */
const NO_MANIFEST = "none";

export interface AdoptOptions {
	semester: string;
	/** Folder relative to the workspace root. */
	folder: string;
	apply: boolean;
	/** Apply only: the plan's hash, or `none`. */
	baseSha256?: string;
	code?: string;
	title?: string;
}

interface Outcome {
	sections: AdoptSection[];
	items: AdoptItem[];
	skipped: [string, string][];
}

/** Longest stretch of synchronous indexing before the event loop gets a turn (a stdin `cancel`, Obsidian's UI). */
const YIELD_BUDGET_MS = 8;

/**
 * Yields to the event loop at the start, after every count event (50 files) and whenever the time budget is
 * spent, so a stdin `cancel` line is read while indexing and a host UI stays responsive on big folders.
 */
async function index(doc: TomlDocument, walk: Walk, hooks: AdoptHooks): Promise<Outcome> {
	const tracked = trackedPaths(doc);
	const fresh = (f: Found): boolean => !tracked.has(f.path);

	// X.md + X.pdf in one directory: the Markdown file is the item, the PDF its companion.
	const notes = new Set<string>();
	for (const found of walk.files.filter(fresh)) {
		const [dir, name] = splitName(found.path);
		const [stem, ext] = stemExt(name);
		if (ext.toLowerCase() === "md") notes.add(JSON.stringify([dir, stem]));
	}
	const companions = new Map<string, string[]>();
	const absorbed = new Set<string>();
	for (const found of walk.files.filter(fresh)) {
		const [dir, name] = splitName(found.path);
		const [stem, ext] = stemExt(name);
		const key = JSON.stringify([dir, stem]);
		if (ext.toLowerCase() === "pdf" && notes.has(key)) {
			companions.set(key, [...(companions.get(key) ?? []), found.path]);
			absorbed.add(found.path);
		}
	}

	const order = [...walk.top];
	if (walk.rootFiles && !order.includes(GENERAL)) order.push(GENERAL);
	const total = walk.files.filter((f) => fresh(f) && !absorbed.has(f.path)).length;
	const outcome: Outcome = { sections: [], items: [], skipped: [...walk.skipped] };
	const bySection = new Map<string, Found[]>();
	for (const found of walk.files) {
		const list = bySection.get(found.section);
		if (list === undefined) bySection.set(found.section, [found]);
		else list.push(found);
	}
	const items = new ItemIndex(doc);
	let done = 0;
	let sliceStart = performance.now();
	await setImmediate();
	sliceStart = performance.now();
	for (const section of order) {
		const { id, isNew } = ensureSection(doc, section);
		outcome.sections.push({ title: section, new: isNew });
		const used = items.titles(id);
		for (const found of bySection.get(section) ?? []) {
			if (tracked.has(found.path) || absorbed.has(found.path)) continue;
			if (hooks.signal?.aborted === true) throw cancelledError("index");
			const [dir, name] = splitName(found.path);
			const [stem, ext] = stemExt(name);
			let title: string;
			if (!used.has(stem)) {
				title = stem;
			} else if (!used.has(found.path)) {
				title = found.path;
			} else {
				outcome.skipped.push([found.path, "title-conflict"]);
				continue;
			}
			const isNote = ext.toLowerCase() === "md";
			const extra = isNote ? [...(companions.get(JSON.stringify([dir, stem])) ?? [])].sort(natural) : [];
			const kind = isNote ? "note" : "file";
			addItem(doc, id, kind, title, found.path, items);
			if (extra.length > 0) {
				const last = entries(doc, "items").at(-1);
				if (last === undefined) throw new Error("item not found");
				doc.setValue(last, "companions", extra);
			}
			outcome.items.push({ path: found.path, title, kind, companions: extra });
			done += 1;
			const counted = done % 50 === 0;
			if (counted) hooks.onEvent?.(countEvent("index", done, total));
			if (counted || performance.now() - sliceStart >= YIELD_BUDGET_MS) {
				await setImmediate();
				sliceStart = performance.now();
			}
		}
	}
	hooks.onEvent?.(countEvent("index", done, total));
	return outcome;
}

export async function adopt(root: string, request: AdoptOptions, hooks: AdoptHooks = {}): Promise<AdoptResult> {
	const { year, term } = semesterParts(request.semester);
	const semesterDir = rustJoin(root, year, term);
	if (request.folder === "" || nodePath.isAbsolute(request.folder) || request.folder.split(/[\\/]/).some((p) => p === "." || p === "..")) {
		throw new Error(`--folder must be a relative path: ${request.folder}`);
	}
	const folder = rustJoin(root, request.folder);
	safePath(folder);
	if (fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) throw new Error(`not a directory: ${folder}`);
	if (!request.apply && request.baseSha256 !== undefined) throw new Error("--base-sha256 requires --apply");
	const name = nodePath.basename(folder);
	const placementOk = comparePaths(nodePath.dirname(folder), semesterDir) === 0;

	const existing = findManifest(folder);
	let doc: TomlDocument | undefined;
	let original: Buffer | undefined;
	if (existing !== undefined) {
		({ doc, bytes: original } = load(existing));
		const stem = nodePath.basename(existing, ".toml");
		if (doc.root.str("code") !== stem) throw new Error(`${existing}: code must match ${stem}`);
	}
	const base = original === undefined ? undefined : sha256Hex(original);
	if (existing !== undefined && (request.code !== undefined || request.title !== undefined)) {
		throw new Error("--code and --title only apply to a folder without a manifest");
	}

	// Code and title: the manifest wins, then explicit options, then the folder name.
	const inferred = infer(name);
	const explicitTitle = request.title?.trim();
	const code = doc ? doc.root.str("code") : (request.code ?? inferred.code);
	const title = doc ? doc.root.str("title") : explicitTitle !== undefined && explicitTitle !== "" ? explicitTitle : inferred.title;
	const needs: AdoptNeed[] = [];
	if (existing === undefined) {
		if (code === undefined) needs.push("code");
		if (title === undefined) needs.push("title");
	}
	let manifestPath = existing;
	if (manifestPath === undefined && code !== undefined && request.apply && needs.length === 0) {
		checkCode(code);
		manifestPath = rustJoin(folder, `${code}.toml`);
	}

	if (request.apply) {
		if (needs.length > 0) throw new Error(`missing ${needs.map((n) => `--${n}`).join(" and ")}`);
		const wanted = request.baseSha256;
		if (wanted === undefined) throw new Error("missing --base-sha256 (use the plan's base_sha256, or none)");
		if (wanted !== NO_MANIFEST && !/^[0-9a-fA-F]{64}$/.test(wanted)) throw new Error("--base-sha256 must be 64 hex digits or none");
		if (wanted.toLowerCase() !== (base ?? NO_MANIFEST)) throw new Error(`${manifestPath ?? folder} changed since read; retry`);
	}

	const created = doc === undefined;
	const working = doc ?? newSubject(code ?? "", title ?? "");
	if (created && request.apply) {
		const applied = code ?? "";
		checkCode(applied);
		const dash = name.indexOf("-");
		const prefix = dash >= 0 ? name.slice(0, dash) : undefined;
		if (prefix !== undefined && isCode(prefix) && prefix !== applied) {
			throw new Error(`folder code ${prefix} must match --code ${applied}`);
		}
		if (placementOk) refuseDuplicateCode(semesterDir, folder, applied);
	}

	const counts = existingCounts(working);
	hooks.onEvent?.(phaseEvent("scan"));
	const walk: Walk = { top: [], files: [], rootFiles: false, skipped: [] };
	const manifestName = manifestPath === undefined ? undefined : nodePath.basename(manifestPath);
	await walkDir(folder, "", undefined, manifestName, walk, hooks);
	hooks.onEvent?.(countEvent("scan", walk.files.length, walk.files.length));

	hooks.onEvent?.(phaseEvent("index"));
	const outcome = await index(working, walk, hooks);

	let added: AdoptResult["added"];
	let finalBase = base ?? null;
	let finalManifest = existing;
	if (request.apply) {
		const newSections = outcome.sections.filter((s) => s.new).length;
		added = { sections: newSections, items: outcome.items.length };
		if (created || newSections > 0 || outcome.items.length > 0) {
			await setImmediate();
			if (hooks.signal?.aborted === true) throw cancelledError("index");
			hooks.onEvent?.(phaseEvent("commit"));
			refreshProgress(working);
			const target = manifestPath ?? folder;
			if (original !== undefined) {
				replaceChecked(target, original, working);
			} else {
				if (fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined) throw new Error(`${target} changed since read; retry`);
				publishNew(target, working);
			}
			hooks.onEvent?.(countEvent("commit", 1, 1));
			finalBase = sha256Hex(Buffer.from(working.toString(), "utf8"));
			finalManifest = target;
		}
	}

	const result: AdoptResult = {
		mode: request.apply ? "apply" : "plan",
		folder: nodePath.resolve(folder),
		manifest: finalManifest === undefined ? null : nodePath.resolve(finalManifest),
		base_sha256: finalBase,
		placement: placementOk ? "ok" : "outside-semester",
		needs,
		code: code ?? null,
		title: title ?? null,
		existing: counts,
		sections: outcome.sections,
		items: outcome.items,
		skipped: outcome.skipped.map(([path, reason]): AdoptSkipped => ({ path, reason })),
	};
	if (!placementOk) result.suggested_path = nodePath.resolve(semesterDir, name);
	if (added !== undefined) result.added = added;
	return result;
}
