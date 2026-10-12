import type { CourseCheckResult, MoodleCourse, MoodleTerm } from "../contract";
import { relativeTime } from "./inspector-model";

export interface CourseRow {
	readonly course: MoodleCourse;
	readonly label: string;
	readonly codeLabel: string;
	/** Only courses with a known code and destination can be imported. */
	readonly selectable: boolean;
	readonly selected: boolean;
	readonly localUpdate: string;
	readonly change: string;
	readonly changed: boolean;
}

/** Rows per Moodle term, with local update times keyed by subject code. */
export function courseRows(
	terms: readonly MoodleTerm[],
	lastUpdates: ReadonlyMap<string, string | null | undefined>,
	checks: ReadonlyMap<string, CourseCheckResult>,
	checkEnabled: boolean,
	selected: ReadonlySet<string>,
	now: Date,
): CourseGroup[] {
	return terms.map((term) => {
		const rows = term.courses.map((course) => {
			const selectable = course.code !== null && course.destination !== null;
			const local = course.manifest !== null;
			const stamp = course.code === null ? undefined : lastUpdates.get(course.code);
			const check = checks.get(course.url);
			return {
				course,
				label: course.code ? `${course.code} \u00b7 ${course.title}` : course.title,
				codeLabel: course.code ?? "Code unknown",
				selectable,
				selected: selectable && selected.has(course.url),
				localUpdate: !local ? "Never imported" : stamp ? relativeTime(stamp, now) : "Not recorded",
				change: selectable ? remoteChangeLabel(check, local, checkEnabled) : "Code unknown",
				changed: checkEnabled && check?.changed === true,
			};
		});
		return {
			title: term.title,
			rows,
			selectedCount: rows.filter((r) => r.selected).length,
			selectableCount: rows.filter((r) => r.selectable).length,
		};
	});
}

export interface CourseGroup {
	readonly title: string;
	readonly rows: CourseRow[];
	/** Selected importable courses in this term (kept even while the group is collapsed). */
	readonly selectedCount: number;
	readonly selectableCount: number;
}

/** Open terms by title; null = untouched default (first term open, the rest collapsed). */
export type OpenTerms = ReadonlySet<string> | null;

export function isTermOpen(open: OpenTerms, title: string, index: number): boolean {
	return open === null ? index === 0 : open.has(title);
}

/** The open set after toggling one term, materialised from the current (possibly default) state. */
export function toggleTerm(open: OpenTerms, titles: readonly string[], title: string): Set<string> {
	const next = new Set(titles.filter((t, i) => isTermOpen(open, t, i)));
	if (!next.delete(title)) next.add(title);
	return next;
}

export function remoteChangeLabel(check: CourseCheckResult | undefined, local: boolean, enabled: boolean): string {
	if (!local) return "Not local yet";
	if (!enabled || !check) return "Not checked";
	if (!check.complete) return "Check incomplete";
	if (!check.changed) return "None detected";
	const count = check.new.items.length + check.new.files.length;
	return count > 0 ? `${count} new material${count === 1 ? "" : "s"}` : "Changes detected";
}

export function changedCourseUrls(courses: readonly MoodleCourse[], checks: ReadonlyMap<string, CourseCheckResult>): string[] {
	return courses.filter((course) => checks.get(course.url)?.changed === true).map((course) => course.url);
}
