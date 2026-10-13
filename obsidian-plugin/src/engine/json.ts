// Builders for the contract.ts result shapes from a loaded manifest.

import * as nodePath from "node:path";
import type { Attachment, Item, ItemStatus, Section, SubjectRef } from "../contract";
import { artifacts, entries, field, rating } from "./storage/manifest";
import { completesChildren, completionState, subtreeProgress } from "./storage/progress";
import { absolute } from "./storage/subjects";
import type { Table, TomlDocument } from "./toml/document";

/** `Item` plus the `companions` list the CLI also reported for root items. */
export type ItemNode = Item & { companions: string[] };

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function subjectJson(path: string, doc: TomlDocument): SubjectRef {
	const sync = doc.data.sync as Record<string, unknown> | undefined;
	return {
		code: doc.root.str("code") ?? "",
		title: doc.root.str("title") ?? "",
		manifest: absolute(path),
		folder: absolute(nodePath.dirname(path)),
		last_local_update: text(sync?.last_local_update),
	};
}

export function moodleSourceId(doc: TomlDocument): string | null {
	return text((doc.data.moodle as Record<string, unknown> | undefined)?.source_id);
}

export function sectionsJson(doc: TomlDocument): Section[] {
	return entries(doc, "sections").map((s) => ({
		id: field(s, "id"),
		title: field(s, "title"),
		path: s.str("path") ?? null,
		source_url: s.str("source_url") ?? null,
	}));
}

function attachmentsJson(doc: TomlDocument, id: string): Attachment[] {
	return artifacts(doc)
		.filter((a) => a.work_item_id === id)
		.map((a) => {
			const reviews = Array.isArray(a.reviews) ? (a.reviews as Record<string, unknown>[]) : [];
			return {
				id: text(a.id) ?? "",
				path: text(a.path),
				source_url: text(a.source_url),
				status: text(a.status) ?? "",
				diagnostic: text(a.diagnostic),
				pending_reviews: reviews.filter((r) => r.state === "pending").length,
			};
		});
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
	return {
		id,
		address,
		number,
		section,
		kind: root ? (entry.str("kind") ?? null) : null,
		title: field(entry, "title"),
		path: entry.str("path") ?? null,
		companions: root && Array.isArray(companions) ? companions.filter((c): c is string => typeof c === "string") : [],
		status,
		rating: weight === null ? null : Number(weight),
		done: entry.bool("done") ?? false,
		state: completionState(entry),
		progress: hasChildren ? subtreeProgress(entry, inherited).toJSON() : null,
		source_url: root ? (entry.str("source_url") ?? null) : null,
		attachments: id === null ? [] : attachmentsJson(doc, id),
		subtasks,
	};
}
