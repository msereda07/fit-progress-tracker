// Port of `src/import/mod.rs` model types. Paths are strings; `BTreeMap<String, _>` becomes a `Map`
// whose iteration order callers take from `sortedKeys` (UTF-8 byte order).

export interface Source {
	id: string;
	url: string;
}

export interface Diagnostic {
	source_id: string;
	code: string;
	message: string;
}

export type ActivityKind = "page" | "assignment" | "folder" | "resource" | "link-only" | "label";

export interface FileReference {
	source: Source;
	owner_id: string;
	label: string;
}

export interface Activity {
	source: Source;
	title: string;
	kind: ActivityKind;
	inline_html: string;
	detail_html: string | null;
	capture: string | null;
	files: FileReference[];
}

export interface Section {
	source: Source;
	title: string;
	summary_html: string;
	capture_dir: string | null;
	activities: Activity[];
}

export interface Course {
	source: Source;
	code: string;
	title: string;
	input_dir: string | null;
	/** Keyed by section source ID; iterate with `sortedKeys`. */
	direct_files: Map<string, FileReference[]>;
	sections: Section[];
	diagnostics: Diagnostic[];
}

/** `url_key` -> subject-relative path. Iterate with `sortedKeys`. */
export type LinkMap = Map<string, string>;

export function cloneCourse(c: Course): Course {
	return structuredClone(c);
}
