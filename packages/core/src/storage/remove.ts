// Graph node deletion (keep target as a `link`, drop all children) and Inspector item removal
// (remove item files & entry, replacing itself and its first children with `link` nodes, dropping grandchildren+).

import * as fs from "node:fs";
import type { Table, TomlDocument } from "../toml/document";
import { relativeFile } from "./discovery";
import { entries, field } from "./manifest";
import { setField } from "./progress";
import { DELETED_SCHEME, deletedRows, isSharedList, itemPaths, readState } from "./shared";
import { ioMessage, isNotFound } from "./workspace";

const get = (t: Table, key: string): string | undefined => t.str(key);
const set = (doc: TomlDocument, t: Table, key: string, v: string): void => setField(doc, t, key, v);

function safeUnlink(subjectDir: string, relPath: string | undefined): void {
	if (!relPath) return;
	let full: string;
	try {
		full = relativeFile(subjectDir, relPath);
	} catch {
		return;
	}
	try {
		if (fs.statSync(full).isFile()) fs.unlinkSync(full);
	} catch (error) {
		if (!isNotFound(error)) throw new Error(`${full}: remove failed: ${ioMessage(error)}`);
	}
}

function purgeItemFilesAndArtifacts(subjectDir: string, doc: TomlDocument, itemRow: Table): void {
	const itemId = get(itemRow, "id");
	safeUnlink(subjectDir, get(itemRow, "path"));
	const companions = itemRow.value("companions");
	if (Array.isArray(companions)) {
		for (const c of companions) {
			if (typeof c === "string") safeUnlink(subjectDir, c);
		}
	}
	if (!itemId) return;
	const artifacts = doc.root.aot("artifacts") ?? [];
	for (const art of [...artifacts]) {
		if (get(art, "work_item_id") !== itemId) continue;
		safeUnlink(subjectDir, get(art, "path"));
		for (const sub of ["versions", "candidates", "reviews"]) {
			for (const row of art.aot(sub) ?? []) {
				for (const key of ["path", "source_baseline", "rendered_baseline", "semantic_baseline"]) {
					safeUnlink(subjectDir, get(row, key));
				}
			}
		}
		doc.removeTable(doc.root, "artifacts", art);
	}
}

function nextLinkId(doc: TomlDocument): string {
	const taken = new Set((doc.root.aot("links") ?? []).map((t) => get(t, "id")).filter((id): id is string => id !== undefined));
	for (let n = 1; ; n++) {
		const candidate = `link-${n}`;
		if (!taken.has(candidate)) return candidate;
	}
}

/** Records a deleted shared file so it can be listed and downloaded again; a second record of a path is the first one. */
export function recordDeleted(doc: TomlDocument, path: string, section: string, size: number | null): string {
	const known = deletedRows(doc).find((entry) => entry.path === path);
	if (known !== undefined) return field(known.row, "id");
	const id = pushDeletedLink(doc, `${DELETED_SCHEME}${path}`, path, null);
	const row = (doc.root.aot("links") ?? []).find((t) => get(t, "id") === id) as Table;
	set(doc, row, "section", section);
	if (size !== null) setField(doc, row, "size", BigInt(size));
	return id;
}

/** Deletes an item of a shared list: its files go, and each file that can be downloaded again is recorded. */
function removeSharedItem(dir: string, doc: TomlDocument, item: Table): string | null {
	const known = readState(dir)?.files;
	const section = field(item, "section");
	let first: string | null = null;
	for (const path of itemPaths(item)) {
		const file = known?.get(path);
		// Without the sync state it is unknown where a file came from, so it is recorded too.
		if (known !== undefined && file === undefined) continue;
		const size = file?.size ?? fs.lstatSync(relativeFile(dir, path), { throwIfNoEntry: false })?.size ?? null;
		const id = recordDeleted(doc, path, section, size);
		first ??= id;
	}
	purgeItemFilesAndArtifacts(dir, doc, item);
	doc.removeTable(doc.root, "items", item);
	return first;
}

function pushDeletedLink(doc: TomlDocument, url: string, title: string, parentId: string | null): string {
	if (!doc.root.has("links")) doc.ensureCollection("links");
	const id = nextLinkId(doc);
	const fields: [string, string][] = [
		["id", id],
		["url", url],
		["title", title],
		["type", "link"],
		["reason", "deleted"],
	];
	if (parentId !== null) fields.push(["parent", parentId]);
	doc.pushTable(doc.root, "links", fields);
	return id;
}

/** Collects all descendant item, link, and page-section IDs strictly below `rootIds` (BFS). */
function collectDescendants(
	doc: TomlDocument,
	rootIds: readonly string[],
): { itemIds: Set<string>; linkIds: Set<string>; sectionIds: Set<string> } {
	const itemIds = new Set<string>();
	const linkIds = new Set<string>();
	const sectionIds = new Set<string>();
	const queue = [...rootIds];
	const visited = new Set<string>(rootIds);
	while (queue.length > 0) {
		const current = queue.shift()!;
		for (const sec of entries(doc, "sections")) {
			const id = get(sec, "id");
			if (!id || visited.has(id)) continue;
			if (get(sec, "parent_item") === current || (sectionIds.has(current) && get(sec, "parent") === current)) {
				visited.add(id);
				sectionIds.add(id);
				queue.push(id);
			}
		}
		for (const item of entries(doc, "items")) {
			const id = get(item, "id");
			if (!id || visited.has(id)) continue;
			if (get(item, "parent") === current || (sectionIds.has(current) && get(item, "section") === current)) {
				visited.add(id);
				itemIds.add(id);
				queue.push(id);
			}
		}
		for (const link of doc.root.aot("links") ?? []) {
			const id = get(link, "id");
			if (!id || visited.has(id)) continue;
			if (get(link, "parent") === current) {
				visited.add(id);
				linkIds.add(id);
				queue.push(id);
			}
		}
	}
	return { itemIds, linkIds, sectionIds };
}

function removeSections(doc: TomlDocument, sectionIds: ReadonlySet<string>): void {
	if (sectionIds.size === 0) return;
	for (const sec of [...entries(doc, "sections")]) {
		const id = get(sec, "id");
		if (id && sectionIds.has(id)) {
			doc.removeTable(doc.root, "sections", sec);
		}
	}
}

export interface DeleteNodeOutcome {
	linkId: string | null;
	removedItems: string[];
	removedLinks: string[];
}

/**
 * Deletes a node from the graph: removes the target item's local files and ALL descendants (items and links),
 * leaving a single `link`-type gray node in place of the target (`link remains, childs gone`).
 */
export function deleteNodeToLink(subjectDir: string, doc: TomlDocument, targetId: string): DeleteNodeOutcome {
	const items = entries(doc, "items");
	const targetItem = items.find((t) => get(t, "id") === targetId);
	const links = doc.root.aot("links") ?? [];
	const targetLink = targetItem === undefined ? links.find((t) => get(t, "id") === targetId) : undefined;
	if (targetItem === undefined && targetLink === undefined) {
		throw new Error(`node not found: ${targetId}`);
	}
	if (targetItem !== undefined && isSharedList(subjectDir, doc)) {
		return { linkId: removeSharedItem(subjectDir, doc, targetItem), removedItems: [targetId], removedLinks: [] };
	}

	const desc = collectDescendants(doc, [targetId]);
	const removedItems: string[] = [];
	const removedLinks: string[] = [];

	// Remove all descendant items + files.
	for (const item of [...entries(doc, "items")]) {
		const id = get(item, "id");
		if (id && desc.itemIds.has(id)) {
			purgeItemFilesAndArtifacts(subjectDir, doc, item);
			doc.removeTable(doc.root, "items", item);
			removedItems.push(id);
		}
	}
	// Remove all descendant links.
	for (const link of [...(doc.root.aot("links") ?? [])]) {
		const id = get(link, "id");
		if (id && desc.linkIds.has(id)) {
			doc.removeTable(doc.root, "links", link);
			removedLinks.push(id);
		}
	}
	removeSections(doc, desc.sectionIds);

	if (targetLink !== undefined) {
		set(doc, targetLink, "type", "link");
		set(doc, targetLink, "reason", "deleted");
		return { linkId: field(targetLink, "id"), removedItems, removedLinks };
	}

	const item = targetItem!;
	const url = get(item, "source_url") ?? null;
	const title = get(item, "title") ?? url ?? targetId;
	const itemSec = get(item, "section") ?? null;
	const isPageSection = itemSec !== null && itemSec.startsWith("page-section-");
	const parent = get(item, "parent") ?? (isPageSection ? itemSec : null);
	purgeItemFilesAndArtifacts(subjectDir, doc, item);
	doc.removeTable(doc.root, "items", item);
	removedItems.unshift(targetId);

	const linkId = url !== null ? pushDeletedLink(doc, url, title, parent) : null;
	return { linkId, removedItems, removedLinks };
}

export interface RemoveItemOutcome {
	removedItems: string[];
	removedLinks: string[];
	createdLinks: string[];
}

/**
 * Removes an item from the Inspector panel:
 * - If `targetId` is a `[[links]]` node, removes it (and any descendants) completely.
 * - If `targetId` is an `[[items]]` node, deletes its local files/entry and deeper descendants (grandchildren+),
 *   replacing itself and its first (direct) children with `link`-type gray nodes.
 */
export function removeItemWithChildrenAsLinks(subjectDir: string, doc: TomlDocument, targetId: string): RemoveItemOutcome {
	const items = entries(doc, "items");
	const targetItem = items.find((t) => get(t, "id") === targetId);
	const links = doc.root.aot("links") ?? [];
	const targetLink = targetItem === undefined ? links.find((t) => get(t, "id") === targetId) : undefined;
	if (targetItem === undefined && targetLink === undefined) {
		throw new Error(`item not found: ${targetId}`);
	}
	if (targetItem !== undefined && isSharedList(subjectDir, doc)) {
		const link = removeSharedItem(subjectDir, doc, targetItem);
		return { removedItems: [targetId], removedLinks: [], createdLinks: link === null ? [] : [link] };
	}

	const removedItems: string[] = [];
	const removedLinks: string[] = [];
	const createdLinks: string[] = [];

	// Removing a gray/link node from the Inspector deletes it completely.
	if (targetLink !== undefined) {
		const desc = collectDescendants(doc, [targetId]);
		for (const item of [...entries(doc, "items")]) {
			const id = get(item, "id");
			if (id && desc.itemIds.has(id)) {
				purgeItemFilesAndArtifacts(subjectDir, doc, item);
				doc.removeTable(doc.root, "items", item);
				removedItems.push(id);
			}
		}
		for (const link of [...(doc.root.aot("links") ?? [])]) {
			const id = get(link, "id");
			if (id && (id === targetId || desc.linkIds.has(id))) {
				doc.removeTable(doc.root, "links", link);
				removedLinks.push(id);
			}
		}
		removeSections(doc, desc.sectionIds);
		return { removedItems, removedLinks, createdLinks };
	}

	const item = targetItem!;
	const targetUrl = get(item, "source_url") ?? null;
	const targetTitle = get(item, "title") ?? targetUrl ?? targetId;
	const targetSec = get(item, "section") ?? null;
	const targetParent = get(item, "parent") ?? (targetSec?.startsWith("page-section-") ? targetSec : null);

	// Owned page-sections belong to this page; items/links directly inside them count as direct children.
	const ownedSectionIds = new Set(
		entries(doc, "sections")
			.filter((s) => get(s, "parent_item") === targetId)
			.map((s) => get(s, "id"))
			.filter((id): id is string => id !== undefined),
	);

	// Partition descendants into first (direct) children vs deeper descendants (grandchildren+).
	const firstChildItems = entries(doc, "items").filter((t) => {
		const id = get(t, "id");
		if (id === targetId) return false;
		const p = get(t, "parent");
		if (p === targetId) return true;
		const s = get(t, "section");
		return s !== undefined && ownedSectionIds.has(s) && (p === undefined || ownedSectionIds.has(p));
	});
	const firstChildLinks = (doc.root.aot("links") ?? []).filter((t) => {
		const p = get(t, "parent");
		return p === targetId || (p !== undefined && ownedSectionIds.has(p));
	});
	const firstChildIds = [
		...firstChildItems.map((t) => get(t, "id")).filter((id): id is string => id !== undefined),
		...firstChildLinks.map((t) => get(t, "id")).filter((id): id is string => id !== undefined),
	];
	const deeper = collectDescendants(doc, firstChildIds);

	// 1. Delete deeper descendants completely.
	for (const row of [...entries(doc, "items")]) {
		const id = get(row, "id");
		if (id && deeper.itemIds.has(id)) {
			purgeItemFilesAndArtifacts(subjectDir, doc, row);
			doc.removeTable(doc.root, "items", row);
			removedItems.push(id);
		}
	}
	for (const row of [...(doc.root.aot("links") ?? [])]) {
		const id = get(row, "id");
		if (id && deeper.linkIds.has(id)) {
			doc.removeTable(doc.root, "links", row);
			removedLinks.push(id);
		}
	}
	removeSections(doc, new Set([...ownedSectionIds, ...deeper.sectionIds]));

	// 2. Replace target item itself with a `link` node (if it had a source URL).
	purgeItemFilesAndArtifacts(subjectDir, doc, item);
	doc.removeTable(doc.root, "items", item);
	removedItems.unshift(targetId);

	let parentForChildren: string | null = targetParent;
	if (targetUrl !== null) {
		const selfLinkId = pushDeletedLink(doc, targetUrl, targetTitle, targetParent);
		createdLinks.push(selfLinkId);
		parentForChildren = selfLinkId;
	}

	// 3. Replace first child items with `link` nodes, and convert first child links into `link` nodes under parentForChildren.
	for (const child of firstChildItems) {
		const cid = get(child, "id");
		const curl = get(child, "source_url") ?? null;
		const ctitle = get(child, "title") ?? curl ?? cid ?? "link";
		purgeItemFilesAndArtifacts(subjectDir, doc, child);
		doc.removeTable(doc.root, "items", child);
		if (cid) removedItems.push(cid);
		if (curl !== null) {
			const childLinkId = pushDeletedLink(doc, curl, ctitle, parentForChildren);
			createdLinks.push(childLinkId);
		}
	}
	for (const childLink of firstChildLinks) {
		set(doc, childLink, "type", "link");
		set(doc, childLink, "reason", "deleted");
		if (parentForChildren !== null) set(doc, childLink, "parent", parentForChildren);
		else doc.remove(childLink, "parent");
	}

	return { removedItems, removedLinks, createdLinks };
}
