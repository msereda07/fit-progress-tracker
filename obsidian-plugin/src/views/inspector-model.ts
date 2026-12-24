// Pure model for the item inspector side panel (OBS-06).
// Must not import "obsidian": it is unit-tested directly in Node against the real CLI.
// The panel never writes TOML or frontmatter; every change goes through the Backend and is
// followed by a fresh list-items read.

import { posix, relative, sep } from "path";
import { itemDisplayTitle, linkDisplayTitle } from "../../../packages/core/src/shared/names";
import type { Backend, ItemRef } from "../backend";
import { BackendError } from "../backend";
import type { GraphLink, Int, Item, ListItemsResult, Progress, SubjectRef } from "../contract";
import { toNumber, toNumberOrNull } from "../num";
import { pagesText, ratingFromPages } from "../page-count";
import { deletedIn, formatBytes, remoteLinks, remotePath, remoteUrl } from "../shared-model";
import { NODE_TYPE_INFO, itemFiles, nodeType, notePath, type NodeType } from "./graph-layout";

export const MIN_RATING = 1;
export const MAX_RATING = 10;
/** Slider position shown for an unrated item without a page count until the user rates it. */
export const DEFAULT_RATING = 5;

export const EMPTY_HINT = "Select a node to rate it, open its study note, or remove it.";

export interface ItemSelection {
	kind?: "item";
	semester: string;
	subject: string;
	section: string;
	address: string;
}

export interface LinkSelection {
	kind: "link";
	semester: string;
	subject: string;
	linkId?: string | null;
	url: string;
	title?: string;
	type?: NodeType;
	parentId?: string | null;
	reason?: string;
}

/** A folder of a subject's shared materials; `section` is null for the subject node itself. */
export interface FolderSelection {
	kind: "folder";
	semester: string;
	subject: string;
	section: string | null;
}

/** What the study graph (or a section hub row) selects. */
export type Selection = ItemSelection | LinkSelection | FolderSelection;

export function isLinkSelection(selection: Selection): selection is LinkSelection {
	return selection.kind === "link";
}

/** `last_local_update` is optional in the type: older CLI builds do not report it at all. */
export type InspectorSubject = SubjectRef & { last_local_update?: string | null };
export type InspectorSnapshot = Omit<ListItemsResult, "subject"> & { subject: InspectorSubject };

/** The only Backend surface the panel uses. */
export type InspectorBackend = Pick<Backend, "listItems" | "rate" | "setDone" | "addSubtask"> & Partial<Pick<Backend, "removeItem">>;

// ---- summary ----

export type LocalUpdateKind = "time" | "never" | "unknown";

export interface SummaryModel {
	semesterLabel: string;
	code: string;
	title: string;
	/** Backend `progress.percent`; null when nothing is rated. */
	percent: number | null;
	percentLabel: string;
	/** 0..100 for the bar width. */
	barPercent: number;
	/** e.g. "5 unrated contributors excluded"; null when every contributor is rated. */
	unratedNote: string | null;
	/** null for shared materials, which are synced and not imported. */
	localUpdate: { kind: LocalUpdateKind; label: string } | null;
	/** Manifest file name for the "Saved to" footer, e.g. "IAL.toml"; "" when nothing is downloaded yet. */
	manifestName: string;
}

export interface SubtaskModel {
	address: string;
	title: string;
	done: boolean;
	rating: Int | null;
	ratingLabel: string;
	ref: ItemRef;
}

export interface ItemModel {
	id: string;
	ref: ItemRef;
	breadcrumb: string;
	title: string;
	type: NodeType;
	typeLabel: string;
	icon: string;
	rating: Int | null;
	unrated: boolean;
	slider: { min: number; max: number; value: number; fill: number };
	/** "7 / 10", or "Unrated". */
	ratingLabel: string;
	/** Absolute paths of the item's documents, and their pages: "42 pages", or "42 pages, about 5/10" while unrated. */
	files: string[];
	pagesLabel: string | null;
	done: boolean;
	/** Items with subtasks derive completion from them, so the toggle is read-only. */
	doneLocked: boolean;
	subtasks: SubtaskModel[];
	subtaskCounts: { complete: number; total: number; label: string };
	/** null for items without subtasks. */
	ratedSubtaskProgress: { percent: number | null; label: string } | null;
	actions: { notePath: string | null; pdfPath: string | null; moodleUrl: string | null };
	/** From a shared list: deleting the item removes only the local file. */
	shared: boolean;
	attention: {
		missing: boolean;
		pendingReviews: number;
		failedAttachments: number;
		recoveryAvailable: boolean;
	};
}

export interface LinkModel {
	linkId: string | null;
	title: string;
	url: string;
	type: NodeType;
	typeLabel: string;
	icon: string;
	parentId: string | null;
	reason: string;
	reasonLabel: string;
	/** Set for a file that is only on Nextcloud: its path there, and its size. */
	remote: { path: string; sizeLabel: string } | null;
}

export interface FolderModel {
	title: string;
	/** "88 files" */
	countLabel: string;
	/** Files deleted here that can be downloaded again; `name` is relative to the folder. */
	deleted: { path: string; name: string; sizeLabel: string }[];
	/** Files in here, at any depth, that are only on Nextcloud. */
	remote: { paths: string[]; sizeLabel: string };
}

export type PanelModel =
	| { state: "empty"; summary: SummaryModel | null; message: string }
	| { state: "missing"; summary: SummaryModel; message: string }
	| { state: "item"; summary: SummaryModel; item: ItemModel }
	| { state: "link"; summary: SummaryModel; link: LinkModel }
	| { state: "folder"; summary: SummaryModel; folder: FolderModel };

// ---- formatting ----

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function two(n: number): string {
	return String(n).padStart(2, "0");
}

function sameDay(a: Date, b: Date): boolean {
	return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "Today, 10:42" / "Yesterday" / "03 Oct, 18:21" (local time); other years add the year. */
export function relativeTime(iso: string, now: Date): string {
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return iso;
	const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
	if (sameDay(at, now)) return `Today, ${time}`;
	const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
	if (sameDay(at, yesterday)) return "Yesterday";
	const date = `${two(at.getDate())} ${MONTHS[at.getMonth()]}`;
	return at.getFullYear() === now.getFullYear() ? `${date}, ${time}` : `${date} ${at.getFullYear()}`;
}

/** `null` = the manifest has no timestamp (never imported); `undefined` = the CLI did not report it. */
export function localUpdateModel(value: string | null | undefined, now: Date): NonNullable<SummaryModel["localUpdate"]> {
	if (value === undefined) return { kind: "unknown", label: "Local update: Not checked" };
	if (value === null) return { kind: "never", label: "Local update: Never imported" };
	return { kind: "time", label: `Local update: ${relativeTime(value, now)}` };
}

/** "2026-2027/winter" -> "2026–2027 / Winter". */
export function semesterLabel(semester: string): string {
	const [year = "", term = ""] = semester.split("/");
	const prettyTerm = term ? term.charAt(0).toUpperCase() + term.slice(1) : "";
	const prettyYear = year.replace("-", "\u2013");
	return prettyTerm ? `${prettyYear} / ${prettyTerm}` : prettyYear;
}

function formatPercent(percent: number): string {
	return `${Number.isInteger(percent) ? percent : Number(percent.toFixed(1))}%`;
}

function basename(path: string): string {
	return path.split(/[\\/]/).pop() ?? path;
}

export function summaryModel(snapshot: InspectorSnapshot, semester: string, now: Date): SummaryModel {
	const { subject, progress } = snapshot;
	const unrated = progress.unrated_items;
	const percent = toNumberOrNull(progress.percent);
	return {
		semesterLabel: semesterLabel(semester),
		code: subject.code ?? "",
		title: subject.title ?? "",
		percent,
		percentLabel: percent === null ? "Not rated" : formatPercent(percent),
		barPercent: Math.max(0, Math.min(100, percent ?? 0)),
		unratedNote: unrated > 0 ? `${unrated} unrated contributor${unrated === 1 ? "" : "s"} excluded` : null,
		localUpdate: snapshot.shared === undefined ? localUpdateModel(subject.last_local_update, now) : null,
		manifestName: basename(subject.manifest),
	};
}

// ---- item & link ----

export function findItem(items: Item[], selection: ItemSelection): Item | null {
	return (
		items.find(
			(item) =>
				(!selection.section || item.section === selection.section) &&
				(item.address === selection.address || item.id === selection.address),
		) ?? null
	);
}

export function findLink(links: readonly GraphLink[] | undefined, selection: LinkSelection): GraphLink | null {
	if (!links || links.length === 0) return null;
	if (selection.linkId) {
		const byId = links.find((l) => l.id === selection.linkId);
		if (byId) return byId;
	}
	return links.find((l) => l.url === selection.url) ?? null;
}

function itemSelector(item: Item): string {
	return item.address ?? item.id ?? item.number;
}

export function clampRating(value: number): number {
	return Math.max(MIN_RATING, Math.min(MAX_RATING, Math.round(value)));
}

function sliderFill(value: number): number {
	return (value - MIN_RATING) / (MAX_RATING - MIN_RATING);
}

function pdfPath(item: Item): string | null {
	const withPath = item.attachments.filter((a) => a.path !== null);
	const pdf = withPath.find((a) => a.path?.toLowerCase().endsWith(".pdf")) ?? null;
	return pdf?.path ?? null;
}

function moodleUrl(item: Item): string | null {
	return item.source_url ?? item.attachments.find((a) => a.source_url !== null)?.source_url ?? null;
}

/** Pages of these files together as far as they are counted, or null. */
export type PagesOf = (files: readonly string[]) => number | null;

export function itemModel(snapshot: InspectorSnapshot, selection: ItemSelection, item: Item, pagesOf: PagesOf = () => null): ItemModel {
	const ref: ItemRef = {
		semester: selection.semester,
		subject: selection.subject,
		section: item.section,
		item: itemSelector(item),
	};
	const sectionTitle = snapshot.sections.find((s) => s.id === item.section)?.title ?? item.section;
	const files = itemFiles(item).map((file) => notePath(snapshot.subject.folder, file));
	const pages = pagesOf(files);
	const estimate = item.rating === null && pages !== null ? ratingFromPages(pages) : null;
	const value = toNumber(item.rating ?? estimate ?? DEFAULT_RATING);
	const type = nodeType(item.path, item.source_url, item.node_type);
	const info = NODE_TYPE_INFO[type];
	const subtasks: SubtaskModel[] = item.subtasks.map((sub) => ({
		address: itemSelector(sub),
		title: sub.title,
		done: sub.done,
		rating: sub.rating,
		ratingLabel: sub.rating === null ? "Unrated" : String(sub.rating),
		ref: { ...ref, item: itemSelector(sub) },
	}));
	const complete = subtasks.filter((s) => s.done).length;
	const progress: Progress | null = item.progress;
	const subtaskPercent = toNumberOrNull(progress?.percent ?? null);
	return {
		id: item.id ?? itemSelector(item),
		ref,
		breadcrumb: `Selected item / ${sectionTitle}`,
		title: itemDisplayTitle(item),
		type,
		typeLabel: info.label,
		icon: info.icon,
		rating: item.rating,
		unrated: item.rating === null,
		slider: { min: MIN_RATING, max: MAX_RATING, value, fill: sliderFill(value) },
		ratingLabel: item.rating === null ? "Unrated" : `${item.rating} / ${MAX_RATING}`,
		files,
		pagesLabel: pages === null ? null : `${pagesText(pages)}${estimate === null ? "" : `, about ${estimate}/${MAX_RATING}`}`,
		done: item.state === "done",
		doneLocked: subtasks.length > 0,
		subtasks,
		subtaskCounts: { complete, total: subtasks.length, label: `${complete} of ${subtasks.length} complete` },
		ratedSubtaskProgress:
			subtasks.length === 0
				? null
				: {
						percent: subtaskPercent,
						label:
							subtaskPercent === null
								? "Rated subtask progress: no rated subtasks"
								: `Rated subtask progress: ${formatPercent(subtaskPercent)}`,
					},
		actions: { notePath: item.path, pdfPath: pdfPath(item), moodleUrl: moodleUrl(item) },
		shared: snapshot.shared !== undefined,
		attention: {
			missing: item.status === "MISSING",
			pendingReviews: item.attachments.reduce((sum, attachment) => sum + attachment.pending_reviews, 0),
			failedAttachments: item.attachments.filter((attachment) =>
				attachment.status !== null && ["failed", "unavailable", "ambiguous"].includes(attachment.status)).length,
			recoveryAvailable: item.status === "MISSING" && moodleUrl(item) !== null,
		},
	};
}

function linkReasonLabel(reason: string): string {
	switch (reason) {
		case "depth":
			return "Outside crawl depth";
		case "url_whitelist":
			return "Outside allowed URLs";
		case "type_whitelist":
			return "Content type disabled in settings";
		case "deleted":
			return "Deleted from graph (link kept)";
		case "removed":
			return "Removed from panel (link kept)";
		case "remote":
			return "On Nextcloud, not downloaded";
		default:
			return "Not imported yet";
	}
}

export function linkModel(selection: LinkSelection, stored: GraphLink | null): LinkModel {
	const url = stored?.url ?? selection.url;
	const type = nodeType(null, url, stored?.type ?? selection.type);
	const info = NODE_TYPE_INFO[type];
	const reason = stored?.reason ?? selection.reason ?? "external";
	return {
		linkId: stored?.id ?? selection.linkId ?? null,
		title: linkDisplayTitle({ title: stored?.title ?? selection.title ?? url, url, type }),
		url,
		type,
		typeLabel: info.label,
		icon: info.icon,
		parentId: stored?.parent ?? selection.parentId ?? null,
		reason,
		reasonLabel: linkReasonLabel(reason),
		remote: remotePath(url) === null ? null : { path: remotePath(url)!, sizeLabel: stored?.size === undefined ? "" : formatBytes(stored.size) },
	};
}

/** null when the section is gone. */
export function folderModel(snapshot: InspectorSnapshot, selection: FolderSelection): FolderModel | null {
	const section = snapshot.sections.find((s) => s.id === selection.section);
	if (selection.section !== null && section === undefined) return null;
	const count = snapshot.items.filter((item) => section === undefined || item.section === section.id).length;
	// A section of a shared list is named after its folder and has no path of its own.
	const inside = section === undefined ? "" : `${section.path ?? section.title}/`;
	const remote = remoteLinks(snapshot).filter((link) => section === undefined || link.parent === section.id);
	return {
		title: section?.title ?? snapshot.subject.title ?? "",
		countLabel: `${count} ${count === 1 ? "file" : "files"}`,
		deleted: deletedIn(snapshot.shared?.deleted ?? [], selection.section).map(({ path, size }) => ({
			path,
			name: path.startsWith(inside) ? path.slice(inside.length) : path,
			sizeLabel: size === null ? "" : formatBytes(size),
		})),
		remote: {
			paths: remote.map((link) => remotePath(link.url)!),
			sizeLabel: formatBytes(remote.reduce((sum, link) => sum + (link.size ?? 0), 0)),
		},
	};
}

export function panelModel(snapshot: InspectorSnapshot | null, selection: Selection | null, now: Date, pagesOf?: PagesOf): PanelModel {
	if (!snapshot || !selection) return { state: "empty", summary: null, message: EMPTY_HINT };
	const summary = summaryModel(snapshot, selection.semester, now);
	if (isLinkSelection(selection)) {
		const stored = findLink(snapshot.links, selection);
		// If the link was imported into an item with the same source_url (or path, on Nextcloud), switch to showing that item.
		if (!stored) {
			const promoted = snapshot.items.find((i) => i.source_url === selection.url || itemFiles(i).some((path) => remoteUrl(path) === selection.url));
			if (promoted) {
				return {
					state: "item",
					summary,
					item: itemModel(snapshot, { semester: selection.semester, subject: selection.subject, section: promoted.section, address: itemSelector(promoted) }, promoted, pagesOf),
				};
			}
			// If it had a manifest linkId and is no longer present, it was removed completely.
			if (selection.linkId) {
				return { state: "missing", summary, message: "This link was removed from the subject. Select another node." };
			}
		}
		return { state: "link", summary, link: linkModel(selection, stored) };
	}
	if (selection.kind === "folder") {
		const folder = folderModel(snapshot, selection);
		if (folder === null) return { state: "missing", summary, message: "This folder is no longer in the list. Select another node." };
		return { state: "folder", summary, folder };
	}
	const item = findItem(snapshot.items, selection);
	if (!item) return { state: "missing", summary, message: "This item is no longer in the subject. Select another node." };
	return { state: "item", summary, item: itemModel(snapshot, selection, item, pagesOf) };
}

// ---- mutations ----

export type Mutation =
	| { kind: "rate"; ref: ItemRef; rating: number }
	| { kind: "done"; ref: ItemRef; done: boolean }
	| { kind: "addSubtask"; ref: ItemRef & { section: string }; title: string }
	| { kind: "removeItem"; targetId: string };

/** Slider value -> the exact `rate` call. Out-of-range values are clamped to 1..10 integers. */
export function rateMutation(ref: ItemRef, value: number): Mutation {
	return { kind: "rate", ref, rating: clampRating(value) };
}

export function doneMutation(ref: ItemRef, done: boolean): Mutation {
	return { kind: "done", ref, done };
}

/** null when the title is blank. */
export function addSubtaskMutation(ref: ItemRef, title: string): Mutation | null {
	const trimmed = title.trim();
	if (trimmed === "") return null;
	return { kind: "addSubtask", ref: { ...ref, section: ref.section ?? "" }, title: trimmed };
}

export function removeItemMutation(targetId: string): Mutation {
	return { kind: "removeItem", targetId };
}

/** Run one write through the Backend, then re-read the whole subject (one consistent snapshot). */
export async function applyMutation(
	backend: InspectorBackend,
	selection: Pick<Selection, "semester" | "subject">,
	mutation: Mutation,
): Promise<InspectorSnapshot> {
	switch (mutation.kind) {
		case "rate":
			await backend.rate(mutation.ref, mutation.rating);
			break;
		case "done":
			await backend.setDone(mutation.ref, mutation.done);
			break;
		case "addSubtask":
			await backend.addSubtask(mutation.ref, mutation.title);
			break;
		case "removeItem":
			if (!backend.removeItem) throw new BackendError("failed", "removeItem is not available", "remove-item");
			await backend.removeItem(selection.semester, selection.subject, mutation.targetId);
			break;
	}
	return backend.listItems(selection.semester, selection.subject);
}

// ---- errors ----

export interface ErrorModel {
	code: string;
	title: string;
	message: string;
}

export function describeError(error: unknown): ErrorModel {
	if (error instanceof BackendError) {
		const title = error.code === "conflict" ? "Conflict" : error.code === "failed" ? "Failed" : `Error (${error.code})`;
		const message =
			error.code === "conflict"
				? `${error.message} Nothing was saved; the panel shows the latest data.`
				: error.message;
		return { code: error.code, title, message };
	}
	return { code: "failed", title: "Failed", message: error instanceof Error ? error.message : String(error) };
}

// ---- paths ----

/** Vault-relative POSIX path of a subject-relative file, or null if it lies outside the vault. */
export function vaultRelativePath(vaultBase: string, subjectFolder: string, itemPath: string): string | null {
	const rel = relative(vaultBase, posix.join(subjectFolder.split(sep).join("/"), itemPath));
	if (rel === "" || rel.startsWith("..") || /^[a-zA-Z]:/.test(rel) || rel.startsWith("/")) return null;
	return rel.split(sep).join("/");
}
