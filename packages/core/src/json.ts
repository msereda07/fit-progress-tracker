// Builders for the contract.ts result shapes from a loaded manifest.

import * as nodePath from "node:path";
import type { Attachment, GraphContentType, GraphLink, Item, ItemStatus, Section, SubjectRef } from "./contract";
import { jsonInt } from "./serialize";
import { normalizeContentType } from "./shared/whitelist";
import { entries, field, rating } from "./storage/manifest";
import { completesChildren, completionState, subtreeProgress } from "./storage/progress";
import { DELETED_SCHEME } from "./storage/shared";
import { absolute } from "./storage/subjects";
import type { Table, TomlDocument } from "./toml/document";

/** `Item` plus the `companions` list the CLI also reported for root items. */
export type ItemNode = Item & { companions: string[] };

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function subjectJson(path: string, doc: TomlDocument): SubjectRef {
	const sync = doc.data.sync as Record<string, unknown> | undefined;
	return {
		code: doc.root.str("code") ?? null,
		title: doc.root.str("title") ?? null,
		manifest: absolute(path),
		folder: absolute(nodePath.dirname(path)),
		last_local_update: text(sync?.last_local_update),
	};
}

export function moodleSourceId(doc: TomlDocument): string | null {
	return text((doc.data.moodle as Record<string, unknown> | undefined)?.source_id);
}

/** Section-hub note path of each imported Moodle section, keyed by section `source_id`. */
function hubPaths(doc: TomlDocument): Map<string, string> {
	const out = new Map<string, string>();
	const course = moodleSourceId(doc);
	if (course === null) return out;
	const artifacts = doc.root.aot("artifacts") ?? [];
	for (const s of entries(doc, "sections")) {
		const source = s.str("source_id");
		if (source === undefined || !source.startsWith(`${course}:section:`)) continue;
		const owner = `${course}:cm:hub-${source.slice(source.lastIndexOf(":") + 1)}`;
		const path = artifacts.find((a) => a.str("owner_source_id") === owner)?.str("path");
		if (path !== undefined) out.set(source, path);
	}
	return out;
}

export function sectionsJson(doc: TomlDocument): Section[] {
	const hubs = hubPaths(doc);
	return entries(doc, "sections").map((s) => {
		const out: Section = { id: field(s, "id"), title: field(s, "title"), path: s.str("path") ?? null, source_url: s.str("source_url") ?? null };
		const hub = hubs.get(s.str("source_id") ?? "");
		if (hub !== undefined) out.hub_path = hub;
		const parent = s.str("parent");
		if (parent !== undefined) out.parent = parent;
		const parentItem = s.str("parent_item");
		if (parentItem !== undefined) out.parent_item = parentItem;
		const found = s.str("found_in");
		if (found !== undefined) out.found_in = found;
		const anchor = s.str("found_anchor");
		if (anchor !== undefined) out.found_anchor = anchor;
		return out;
	});
}

export function linksJson(doc: TomlDocument): GraphLink[] {
	const rows = doc.root.aot("links") ?? [];
	const out: GraphLink[] = [];
	for (const row of rows) {
		const id = row.str("id");
		const url = row.str("url");
		// Deleted shared files are listed by `sharedJson`; they are not graph nodes.
		if (id === undefined || url === undefined || url.startsWith(DELETED_SCHEME)) continue;
		const type: GraphContentType = normalizeContentType(row.str("type") ?? "") ?? "link";
		out.push({
			id,
			url,
			title: row.str("title") ?? url,
			parent: row.str("parent") ?? null,
			type,
			reason: row.str("reason") ?? "out_of_range",
		});
	}
	return out;
}

function attachmentsJson(doc: TomlDocument, id: string): Attachment[] {
	return (doc.root.aot("artifacts") ?? [])
		.filter((a) => a.str("work_item_id") === id)
		.map((a) => ({
			id: a.str("id") ?? null,
			path: a.str("path") ?? null,
			source_url: a.str("source_url") ?? null,
			status: a.str("status") ?? null,
			diagnostic: a.str("diagnostic") ?? null,
			// Only an array of tables counts; an inline `reviews = [{...}]` is not one.
			pending_reviews: (a.aot("reviews") ?? []).filter((r) => r.str("state") === "pending").length,
		}));
}

/**
 * One item node; `status` is present only for root items. `address` is the `--item` title
 * path, null when a title on the path contains '/'.
 */
export function itemJson(
	doc: TomlDocument,
	entry: Table,
	section: string,
	status: ItemStatus | string | null,
	address: string | null,
	number: string,
	inherited: boolean,
): ItemNode {
	const root = status !== null;
	const children = entry.aot("subtasks") ?? [];
	const hasChildren = children.length > 0;
	const inherit = completesChildren(entry, inherited);
	const subtasks = children.map((child, index) => {
		const title = field(child, "title");
		const childAddress = address !== null && !title.includes("/") ? `${address}/${title}` : null;
		return itemJson(doc, child, section, null, childAddress, `${number}.${index + 1}`, inherit);
	});
	const weight = rating(entry);
	const id = root ? field(entry, "id") : null;
	const companions = entry.value("companions");
	const parent = root ? (entry.str("parent") ?? null) : null;
	const nodeType = root ? (normalizeContentType(entry.str("node_type") ?? "") ?? null) : null;
	const out: ItemNode = {
		id,
		address,
		number,
		section,
		kind: root ? (entry.str("kind") ?? null) : null,
		title: field(entry, "title"),
		path: entry.str("path") ?? null,
		companions: root && Array.isArray(companions) ? companions.filter((c): c is string => typeof c === "string") : [],
		status,
		rating: weight === null ? null : jsonInt(weight),
		done: entry.bool("done") ?? false,
		state: completionState(entry),
		progress: hasChildren ? subtreeProgress(entry, inherited).toJSON() : null,
		source_url: root ? (entry.str("source_url") ?? null) : null,
		attachments: id === null ? [] : attachmentsJson(doc, id),
		subtasks,
	};
	if (parent !== null) out.parent = parent;
	if (nodeType !== null) out.node_type = nodeType;
	return out;
}
