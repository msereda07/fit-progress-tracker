import type { ItemKind } from "../contract";

export interface EngineOptions {
	root: string;
	onStudyChanged?: (semester: string, subject: string) => Promise<void>;
}

/** Item selector: `item` is an id, title path (address) or numeric path. */
export interface ItemRef {
	semester: string;
	subject: string;
	section?: string;
	item: string;
}

/** Request for `adopt`: a dry-run plan, or `apply` with the hash the plan reported. */
export interface AdoptRequest {
	semester: string;
	/** Folder relative to the workspace root. */
	folder: string;
	apply: boolean;
	/** Apply only: the plan's `base_sha256`; null (no manifest yet) is sent as `none`. */
	baseSha256?: string | null;
	code?: string;
	title?: string;
}

export interface AdoptRunOptions {
	signal?: AbortSignal;
}

export interface ProjectNotesResult {
	written: string[];
	unchanged: number;
	skipped: { path: string; reason: string }[];
}

export function parseRating(value: number): number {
	if (!Number.isInteger(value) || value < 1 || value > 10) throw new Error("--rating must be an integer from 1 to 10");
	return value;
}

export function itemKind(kind: string): ItemKind {
	if (kind !== "note" && kind !== "task") throw new Error("--kind must be note or task");
	return kind;
}
