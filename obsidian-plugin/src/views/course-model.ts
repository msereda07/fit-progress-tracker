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
): { title: string; rows: CourseRow[] }[] {
	return terms.map((term) => ({
		title: term.title,
		rows: term.courses.map((course) => {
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
		}),
	}));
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
