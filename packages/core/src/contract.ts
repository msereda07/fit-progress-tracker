// Types for the fit-progress-tracker `--json` contract v1.
// Every `--json` command prints one envelope: { ok, result } or { ok: false, error }.

export const CONTRACT_VERSION = 1;

export type ErrorCode = "usage" | "conflict" | "partial" | "failed" | "cancelled" | "auth_expired";

export interface Warning {
	source_id: string;
	code: string;
	message: string;
}

export interface ErrorBody {
	code: ErrorCode;
	message: string;
}

export interface OkEnvelope<T> {
	v: number;
	ok: true;
	command: string;
	result: T;
	warnings: Warning[];
}

export interface ErrEnvelope {
	v: number;
	ok: false;
	command: string;
	error: ErrorBody;
	warnings?: Warning[];
}

export type Envelope<T> = OkEnvelope<T> | ErrEnvelope;

/**
 * An integer that is a number while it is exact and a bigint beyond 2^53 (Rust prints exact i64 values).
 * Serialize results containing it with `toJson`, never `JSON.stringify`.
 */
export type Int = number | bigint;

export interface Progress {
	rated_items: Int;
	unrated_items: Int;
	completed_weight: Int;
	total_weight: Int;
	/** null when no rated items or zero total weight */
	percent: Int | null;
	bar: string;
}

export type ItemStatus = "TRACKED" | "MISSING" | "FILELESS" | "FAILED" | "AMBIGUOUS" | "UNAVAILABLE";
export type CompletionState = "done" | "working" | "not done";
export type ItemKind = "note" | "task";
export type GraphContentType = "doc" | "web" | "img" | "code" | "video" | "link";

export interface Attachment {
	/** null when the artifact has no string id */
	id: string | null;
	/** null if never published */
	path: string | null;
	source_url: string | null;
	/** raw stored artifact status, e.g. "local", "generated", "failed", "unavailable", "ambiguous" */
	status: string | null;
	diagnostic: string | null;
	pending_reviews: number;
}

/** An unfetched or deleted-to-link graph node recorded in the subject manifest (`[[links]]`). */
export interface GraphLink {
	id: string;
	url: string;
	title: string;
	/** Parent item or link ID in the crawled graph; null for root-level links. */
	parent: string | null;
	type: GraphContentType;
	reason: "out_of_range" | "filtered" | "deleted" | "failed" | string;
	/** Bytes; only for a file of the Nextcloud share that is not downloaded (`reason` "remote"), which no manifest holds. */
	size?: number;
}

/** Root item or subtask (recursive). */
export interface Item {
	/** root items only; null for subtasks */
	id: string | null;
	/** value for --item; null if any title on the path contains '/' */
	address: string | null;
	/** numeric path within section, e.g. "1.2" */
	number: string;
	section: string;
	/** root items only */
	kind: ItemKind | string | null;
	title: string;
	/** subject-relative; null for fileless */
	path: string | null;
	/** root items only */
	status: ItemStatus | string | null;
	/** null = unrated */
	rating: Int | null;
	done: boolean;
	state: CompletionState;
	/** Progress for parents, null for leaves */
	progress: Progress | null;
	source_url: string | null;
	/** Parent item ID in a crawled graph, if any. */
	parent?: string | null;
	/** Explicit content type for graph display (`doc`, `web`, `img`, `code`, `video`, `link`). */
	node_type?: GraphContentType | null;
	attachments: Attachment[];
	subtasks: Item[];
}

export interface Section {
	id: string;
	title: string;
	/** null for manual sections */
	path: string | null;
	/** null for manual sections */
	source_url: string | null;
	/** Subject-relative section-hub note of an imported Moodle section (2.3). */
	hub_path?: string;
	/** A resolved page's section (2.3): the section it was found in. Absent for other sections. */
	parent?: string;
	/** For page sections generated under a crawled web page item: the owning manifest item ID. */
	parent_item?: string;
	/** Subject-relative note that links the page, and the `<a id>` anchor of the block linking it. */
	found_in?: string;
	found_anchor?: string;
}

export interface ScanNodeSection {
	title: string;
	anchor: string;
	child_count: number;
}

export interface ScanNodeChild {
	url: string;
	title: string;
	type: GraphContentType;
	section_title: string | null;
	section_anchor: string | null;
	/** True when this URL is not yet imported as an item and not yet tracked in `[[links]]`. */
	is_new: boolean;
	/** True when this URL is already imported as a manifest item. */
	already_imported: boolean;
}

export interface ScanNodeResult {
	url: string;
	final_url: string;
	kind: "page" | "file";
	title: string;
	type: GraphContentType;
	sections: ScanNodeSection[];
	children: ScanNodeChild[];
	new_count: number;
}

export interface SubjectRef {
	/** null when the manifest has no string code */
	code: string | null;
	/** null when the manifest has no string title */
	title: string | null;
	manifest: string;
	folder: string;
	last_local_update?: string | null;
}

export interface Subject extends Omit<SubjectRef, "code" | "title"> {
	code: string;
	title: string;
	moodle_source_id: string | null;
	progress: Progress;
}

export interface MoodleCourse {
	url: string;
	course_id: string;
	title: string;
	code: string | null;
	destination: string | null;
	manifest: string | null;
}

export interface MoodleTerm {
	title: string;
	courses: MoodleCourse[];
}

export interface MoodleCoursesResult {
	semester: string | null;
	terms: MoodleTerm[];
}

export interface CatalogSubject {
	url: string;
	title: string;
	code: string | null;
}

export interface CatalogSemester {
	id: string;
	title: string;
	/** Normalized `YYYY-YYYY/winter|summer` key when recognizable from the heading, else null. */
	semester_key: string | null;
	subjects: CatalogSubject[];
}

export interface StartPageCatalog {
	url: string;
	final_url: string;
	/** True when the page has a recognized semester -> subject structure (Moodle or generic academic catalog). */
	structured: boolean;
	/** True when the page requires authentication (login form, sign-in redirect, or HTTP 401/403). */
	requires_auth: boolean;
	kind: "moodle-frontpage" | "moodle-courses" | "semester-page" | "plain";
	semesters: CatalogSemester[];
}

export interface CourseCheckResult {
	status: "not_local" | "changed" | "unchanged";
	changed: boolean;
	complete: boolean;
	pages: number;
	new: { sections: unknown[]; items: unknown[]; files: unknown[] };
	retitled: unknown[];
	removed: { sections: unknown[]; items: unknown[]; files: unknown[] };
}

export interface ListSemestersResult {
	semesters: string[];
}

export interface ListSubjectsResult {
	subjects: Subject[];
}

export interface ListSectionsResult {
	sections: Section[];
	progress: Progress;
}

/** A shared file deleted locally; it can be downloaded again. */
export interface SharedDeleted {
	id: string;
	/** Path below the subject's `Nextcloud` folder. */
	path: string;
	section: string | null;
	/** Bytes when it was deleted; null when unknown. */
	size: number | null;
}

export interface SharedInfo {
	deleted: SharedDeleted[];
}

/** `nextcloud-check --semester`: which subjects have a folder in the share. */
export interface NextcloudCheckResult {
	/** Folders at the top of the share, with their size in bytes. */
	folders: { name: string; size: number }[];
	/** The subjects of the semester, then others with shared materials in the workspace. */
	subjects: {
		code: string;
		/** Matching folder names: none, one, or several (then nothing is synced). */
		folders: string[];
		synced: boolean;
		/** The folder differs from the last complete sync. */
		changed: boolean;
	}[];
}

/** `nextcloud-check --subject`: what one subject's folder holds. */
export interface NextcloudSubjectResult {
	folder: string;
	folders: { name: string; size: number }[];
	/** Bytes of files that are in no folder. */
	loose: number;
	/** Bytes of the subject's recordings; null when it has none. */
	recordings: number | null;
	/** Free disk space in bytes. */
	free: number;
}

/** `nextcloud-list`: every file of one subject's folder in the share, without its recordings. */
export interface NextcloudListResult {
	folder: string;
	/** Paths below that folder, which are also the paths below the local one. */
	files: { path: string; size: number }[];
}

export interface NextcloudIssue {
	/** Path below the local folder. */
	path: string;
	reason: string;
}

export interface NextcloudSyncResult {
	/** null when the share had nothing to download */
	manifest: string | null;
	folder: string;
	added: string[];
	updated: string[];
	/** Server versions saved next to a file the user edited. */
	copied: { path: string; copy: string }[];
	removed_on_server: string[];
	skipped: NextcloudIssue[];
	failed: NextcloudIssue[];
}

export interface ListItemsResult {
	subject: SubjectRef;
	sections: Section[];
	items: Item[];
	/** Unfetched / out-of-range / deleted-to-link graph nodes stored in `[[links]]`. */
	links?: GraphLink[];
	/** Only for a subject's shared-materials list (`<CODE>/Nextcloud`). */
	shared?: SharedInfo;
	untracked: string[];
	progress: Progress;
}

export interface CreateSubjectResult {
	manifest: string;
	folder: string;
}

export interface AddSectionResult {
	id: string;
	manifest?: string;
}

export interface AddResult {
	id: string;
	note: string | null;
	manifest?: string;
}

export interface AddSubtaskResult {
	address: string;
	progress: Progress;
	manifest?: string;
}

export interface RegisterResult {
	id: string;
	manifest?: string;
}

export interface RateResult {
	item: string;
	rating: number;
	progress: Progress;
	manifest?: string;
}

export interface DoneResult {
	item: string;
	done: boolean;
	progress: Progress;
	manifest?: string;
}

export interface Organisation {
	title: string;
	reason: string;
}

/** NDJSON progress events, printed before the final envelope with `--json --events`. */
export type EventPhase = "login" | "course" | "pages" | "files" | "publish" | "cleanup" | "scan" | "index" | "commit";

export interface PhaseEvent {
	v: number;
	event: "phase";
	phase: EventPhase | string;
}

export interface CountEvent {
	v: number;
	event: "count";
	phase: EventPhase | string;
	done: number;
	/** null while the total is not known yet */
	total: number | null;
}

export type FileOutcome = "downloaded" | "unchanged" | "failed" | "skipped";

export interface FileEvent {
	v: number;
	event: "file";
	phase: "files";
	done: number;
	total: number;
	source_id: string;
	title: string;
	outcome: FileOutcome | string;
	/** only for failed and skipped files */
	code?: string;
	message?: string;
	/** For a picked link blocked by a third-party sign-in (Google, Microsoft): the sign-in page to open. */
	sign_in?: string;
}

export type ImportEvent = PhaseEvent | CountEvent | FileEvent;

export interface AdoptSection {
	title: string;
	new: boolean;
}

export interface AdoptItem {
	path: string;
	title: string;
	kind: string;
	companions: string[];
}

export interface AdoptSkipped {
	path: string;
	reason: string;
}

export type AdoptNeed = "code" | "title";

/** Result of `adopt` in plan or apply mode. */
export interface AdoptResult {
	mode: "plan" | "apply";
	folder: string;
	/** null until a manifest exists */
	manifest: string | null;
	/** SHA-256 of the current manifest bytes; null if there is none. After a write: the new bytes. */
	base_sha256: string | null;
	placement: "ok" | "outside-semester";
	/** only when placement is outside-semester */
	suggested_path?: string;
	needs: AdoptNeed[];
	code: string | null;
	title: string | null;
	existing: { items: number; rated: number; done: number };
	sections: AdoptSection[];
	items: AdoptItem[];
	skipped: AdoptSkipped[];
	/** apply only */
	added?: { sections: number; items: number };
}

/** One still-online link of an imported note (`links`). */
export interface LinkEntry {
	url: string;
	label: string;
	/** "page" becomes a note, "file" is downloaded; guessed from the URL */
	kind: "page" | "file" | string;
	/** "moodle" links need the Moodle session */
	origin: "moodle" | "web" | string;
	/** stored status when an earlier fetch of this URL failed */
	status: string | null;
	diagnostic: string | null;
}

export interface NoteLinks {
	/** subject-relative note path */
	path: string;
	title: string;
	links: LinkEntry[];
}

export interface LinksResult {
	manifest: string;
	notes: NoteLinks[];
}

export interface ImportResult {
	manifest: string;
	/** null for `import-links` */
	root_note: string | null;
	work_items: number;
	mode: "offline" | "live" | "web" | "links" | "crawl";
	organisation: Organisation[];
}

export interface DeleteNodeResult {
	/** ID of the remaining link node (null when the target had no URL and was simply removed). */
	link_id: string | null;
	removed_items: string[];
	removed_links: string[];
	manifest: string;
}

export interface RemoveItemResult {
	removed_items: string[];
	removed_links: string[];
	created_links: string[];
	manifest: string;
}
