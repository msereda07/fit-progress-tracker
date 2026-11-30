// Complexity-weighted progress and completion state of manifest items.

import type { CompletionState, Progress as ProgressJson } from "../contract";
import { jsonInt } from "../serialize";
import type { Table, TomlDocument } from "../toml/document";
import { entries, rating, subtasksOf } from "./manifest";

const I64_MAX = (BigInt(1) << BigInt(63)) - BigInt(1);
const I128_MAX = (BigInt(1) << BigInt(127)) - BigInt(1);
const ZERO = BigInt(0);
const HUNDRED = BigInt(100);

function checked(value: bigint, limit: bigint): bigint {
	if (value > limit) throw new Error("progress overflow");
	return value;
}

export class Progress {
	constructor(
		readonly rated = ZERO,
		readonly unrated = ZERO,
		readonly completed = ZERO,
		readonly total = ZERO,
	) {}

	add(other: Progress): Progress {
		return new Progress(
			checked(this.rated + other.rated, I128_MAX),
			checked(this.unrated + other.unrated, I128_MAX),
			checked(this.completed + other.completed, I128_MAX),
			checked(this.total + other.total, I128_MAX),
		);
	}

	/** Completed share in whole percent; `null` when nothing is rated or the weight is zero. */
	get percent(): bigint | null {
		if (this.rated === ZERO || this.total === ZERO) return null;
		return checked(this.completed * HUNDRED, I128_MAX) / this.total;
	}

	bar(): string {
		if (this.rated === ZERO) return "[          ] not rated";
		if (this.total === ZERO) return "[          ] 0% (zero rated weight)";
		const percent = this.percent ?? ZERO;
		const filled = Number(percent / BigInt(10));
		return `[${"#".repeat(filled)}${" ".repeat(10 - filled)}] ${percent}%`;
	}

	toJSON(): ProgressJson {
		const n = (v: bigint) => jsonInt(checked(v, I64_MAX));
		const percent = this.percent;
		return {
			rated_items: n(this.rated),
			unrated_items: n(this.unrated),
			completed_weight: n(this.completed),
			total_weight: n(this.total),
			percent: percent === null ? null : n(percent),
			bar: this.bar(),
		};
	}

	toString(): string {
		return `${this.bar()} rated ${this.completed}/${this.total}; unrated ${this.unrated}`;
	}
}

/** True when this item's own flags (or an ancestor's) complete everything below it. */
export function completesChildren(entry: Table, inherited: boolean): boolean {
	return inherited || entry.bool("done_override") === true || entry.bool("done") === true;
}

export function completionState(entry: Table): CompletionState {
	const children = subtasksOf(entry);
	if (children === undefined) return entry.bool("done") === true ? "done" : "not done";
	if (entry.bool("done_override") === true || entry.bool("done") === true) return "done";
	let any = false;
	let all = true;
	for (const child of children) {
		const state = completionState(child);
		any ||= state !== "not done";
		all &&= state === "done";
	}
	return all ? "done" : any ? "working" : "not done";
}

/** Weighted progress of one item subtree; `inherited` is true when a done ancestor completes every leaf below it. */
export function subtreeProgress(entry: Table, inherited: boolean): Progress {
	const children = subtasksOf(entry);
	if (children !== undefined) {
		const effective = completesChildren(entry, inherited);
		return children.reduce((sum, child) => sum.add(subtreeProgress(child, effective)), new Progress());
	}
	const weight = rating(entry);
	if (weight === null) return new Progress(ZERO, BigInt(1));
	const done = inherited || entry.bool("done") === true;
	return new Progress(BigInt(1), ZERO, done ? weight : ZERO, weight);
}

export function totalProgress(doc: TomlDocument): Progress {
	return entries(doc, "items").reduce((sum, entry) => sum.add(subtreeProgress(entry, false)), new Progress());
}

/** Writes a scalar keeping its spacing and comment; a no-op when the value is already equal. */
export function setField(doc: TomlDocument, entry: Table, key: string, value: string | bigint | boolean): void {
	if (entry.value(key) === value) return;
	doc.setValue(entry, key, value);
}

function updateParents(doc: TomlDocument, entry: Table, inherited: boolean): void {
	const children = subtasksOf(entry);
	if (children === undefined) {
		doc.remove(entry, "progress");
		return;
	}
	const effective = completesChildren(entry, inherited);
	for (const child of children) updateParents(doc, child, effective);
	setField(doc, entry, "progress", subtreeProgress(entry, inherited).bar());
}

/** Recomputes derived `progress` / `unrated` fields in place and returns the subject totals. */
export function refreshProgress(doc: TomlDocument): Progress {
	const stats = totalProgress(doc);
	const bar = stats.bar();
	if (stats.unrated > I64_MAX) throw new Error("unrated count overflow");
	for (const entry of entries(doc, "items")) updateParents(doc, entry, false);
	setField(doc, doc.root, "progress", bar);
	setField(doc, doc.root, "unrated", stats.unrated);
	return stats;
}
