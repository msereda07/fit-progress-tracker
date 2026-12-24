// Pure folder-to-graph mapping for left-menu folder scoping and click-to-zoom.
// Must not import "obsidian": unit-tested directly in Node.

import { sharedCode } from "../../../packages/core/src/storage/shared";
import type { ListItemsResult } from "../contract";
import type { GraphLayout, GraphNode } from "./graph-layout";

export interface KnownSubjectFolder {
	semester: string;
	subject: string;
	/** Vault-relative path to the subject folder (forward slashes, no leading/trailing slash). */
	vaultPath: string;
}

export type FolderTarget =
	| {
			/** Selected folder is a subject folder: display that subject and fit its graph. */
			kind: "subject";
			semester: string;
			subject: string;
			vaultPath: string;
			folderPath: string;
	  }
	| {
			/** Selected folder is a section/subfolder inside a subject: display that subject and zoom to that section. */
			kind: "section";
			semester: string;
			subject: string;
			vaultPath: string;
			/** Subject-relative folder path (forward slashes, no leading/trailing slash). */
			relativeFolder: string;
			folderPath: string;
	  }
	| {
			/** Selected folder contains one or more subject folders (e.g. a semester folder or vault root). */
			kind: "ancestor";
			folderPath: string;
			subjects: KnownSubjectFolder[];
	  }
	| {
			/** Selected folder is outside every tracked subject. */
			kind: "outside";
			folderPath: string;
	  };

/** Normalize a vault-relative or subject-relative folder path to forward slashes with no leading/trailing slashes. */
export function normalizeFolderPath(raw: string): string {
	const cleaned = raw
		.replace(/\\/g, "/")
		.replace(/^\/+/, "")
		.replace(/\/+$/, "");
	return cleaned === "." ? "" : cleaned;
}

/** Resolve a clicked left-menu folder path against known subject folders in the workspace. */
export function resolveFolderTarget(folderPath: string, subjects: readonly KnownSubjectFolder[]): FolderTarget {
	const norm = normalizeFolderPath(folderPath);
	const normalizedSubjects = subjects
		.map((s) => ({ ...s, vaultPath: normalizeFolderPath(s.vaultPath) }))
		.sort((a, b) => b.vaultPath.length - a.vaultPath.length);

	for (const subj of normalizedSubjects) {
		if (norm === subj.vaultPath) {
			return {
				kind: "subject",
				semester: subj.semester,
				subject: subj.subject,
				vaultPath: subj.vaultPath,
				folderPath: norm,
			};
		}
		if (subj.vaultPath !== "" && norm.startsWith(`${subj.vaultPath}/`)) {
			return {
				kind: "section",
				semester: subj.semester,
				subject: subj.subject,
				vaultPath: subj.vaultPath,
				relativeFolder: norm.slice(subj.vaultPath.length + 1),
				folderPath: norm,
			};
		}
		if (subj.vaultPath === "" && norm !== "") {
			return {
				kind: "section",
				semester: subj.semester,
				subject: subj.subject,
				vaultPath: "",
				relativeFolder: norm,
				folderPath: norm,
			};
		}
	}

	const inside = normalizedSubjects.filter(
		(subj) => norm === "" || (subj.vaultPath !== "" && subj.vaultPath.startsWith(`${norm}/`)),
	);
	// Shared materials are not part of the map of all subjects. A folder that holds nothing else shows them.
	const own = inside.filter((subj) => sharedCode(subj.subject) === null);
	const descendants = own.length > 0 ? own : inside;
	if (descendants.length > 0) {
		return { kind: "ancestor", folderPath: norm, subjects: descendants };
	}

	return { kind: "outside", folderPath: norm };
}

function pathInFolder(candidate: string | null | undefined, folder: string): boolean {
	if (!candidate) return false;
	const norm = normalizeFolderPath(candidate);
	return norm === folder || norm.startsWith(`${folder}/`);
}

/**
 * Returns the graph nodes belonging to `relativeFolder` inside a subject so the view can smoothly zoom to them.
 * Matches:
 * 1. Entire sections whose `section.path` is at or under `relativeFolder` (and all nodes in those sections).
 * 2. Individual items/attachments/sections whose `path` (or hub/page note) is inside `relativeFolder`.
 * 3. Direct gray links, attachments, and fileless descendants attached to matched nodes.
 */
export function nodesForFolder(layout: GraphLayout, data: ListItemsResult, relativeFolder: string): GraphNode[] {
	const rel = normalizeFolderPath(relativeFolder);
	if (rel === "") return [...layout.nodes];

	const matchedSectionIds = new Set<string>();
	for (const section of data.sections) {
		if (pathInFolder(section.path, rel)) matchedSectionIds.add(section.id);
	}

	const pageNote = `${rel}.md`;
	const matchedIds = new Set<string>();
	for (const node of layout.nodes) {
		if (node.section !== null && matchedSectionIds.has(node.section)) {
			matchedIds.add(node.id);
		} else if (pathInFolder(node.path, rel) || (node.path !== null && normalizeFolderPath(node.path) === pageNote)) {
			matchedIds.add(node.id);
		} else if (
			node.kind === "section" &&
			(pathInFolder(node.links?.hub, rel) || pathInFolder(node.links?.page, rel))
		) {
			matchedIds.add(node.id);
		}
	}

	// Include attachments, gray links, and fileless subtasks whose parent node is inside this folder.
	let added = true;
	while (added) {
		added = false;
		for (const node of layout.nodes) {
			if (matchedIds.has(node.id) || node.parent === null || !matchedIds.has(node.parent)) continue;
			if (node.kind === "external" || node.kind === "attachment" || node.path === null) {
				matchedIds.add(node.id);
				added = true;
			}
		}
	}

	// Fallback: match section by id or title segment when a section has no explicit path.
	if (matchedIds.size === 0) {
		const lower = rel.toLowerCase();
		const lastSegment = lower.slice(lower.lastIndexOf("/") + 1);
		for (const section of data.sections) {
			if (section.id.toLowerCase() === lower || section.title.toLowerCase() === lastSegment) {
				for (const node of layout.nodes) {
					if (node.section === section.id) matchedIds.add(node.id);
				}
			}
		}
	}

	return layout.nodes.filter((node) => matchedIds.has(node.id));
}
