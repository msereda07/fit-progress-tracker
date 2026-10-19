// Typed bridge to the fit-progress-tracker CLI JSON mode.
// Must not import "obsidian": it is unit-tested directly in Node.

import { execFile, spawn } from "child_process";
import type {
	AddResult,
	AddSectionResult,
	AddSubtaskResult,
	CreateSubjectResult,
	CourseCheckResult,
	AdoptResult,
	DoneResult,
	Envelope,
	ErrorCode,
	ImportEvent,
	ImportResult,
	ItemKind,
	ListItemsResult,
	ListSectionsResult,
	ListSemestersResult,
	ListSubjectsResult,
	MoodleCoursesResult,
	RateResult,
	Warning,
} from "./contract";
import { CONTRACT_VERSION } from "./contract";
import type { SessionPayload } from "./session-model";
import type { LinksResult } from "./contract";

/** CLI error codes plus bridge-side failures (process could not run, bad output, timeout). */
export type BackendErrorCode = ErrorCode | "spawn" | "protocol" | "timeout";

export class BackendError extends Error {
	readonly code: BackendErrorCode;
	readonly command: string;
	readonly warnings: readonly Warning[];

	constructor(code: BackendErrorCode, message: string, command: string, warnings: readonly Warning[] = []) {
		super(message);
		this.name = "BackendError";
		this.code = code;
		this.command = command;
		this.warnings = warnings;
	}
}

export interface BackendOptions {
	binary: string;
	root: string;
	timeoutMs?: number;
	onStudyChanged?: (semester: string, subject: string) => Promise<void>;
}

export interface RunOptions {
	/** Write commands are retried once when the CLI reports `conflict`. */
	write?: boolean;
}

export interface RunResult<T> {
	result: T;
	warnings: Warning[];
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

/** A streaming command: progress events arrive via the callback, `done` settles with the final envelope. */
export interface EventRun<T> {
	done: Promise<RunResult<T>>;
	/** Ask the CLI to stop (`cancel` on stdin). Force-kills only if no envelope follows within the grace period. */
	cancel(): void;
}

export interface EventRunOptions {
	/** Overall deadline for the run (default 30 min). */
	timeoutMs?: number;
	/** Wait for an envelope this long after cancel() before killing the process (default 15 s). */
	cancelGraceMs?: number;
	session?: SessionPayload;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const EVENTS_TIMEOUT_MS = 30 * 60_000;
export const CANCEL_GRACE_MS = 15_000;
const MAX_BUFFER = 64 * 1024 * 1024;
const EVENT_NAMES: readonly string[] = ["phase", "count", "file"];

export class Backend {
	readonly binary: string;
	readonly root: string;
	readonly timeoutMs: number;
	private readonly onStudyChanged: BackendOptions["onStudyChanged"];

	constructor(options: BackendOptions) {
		this.binary = options.binary;
		this.root = options.root;
		this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.onStudyChanged = options.onStudyChanged;
	}

	async run<T>(command: string, args: string[] = [], options: RunOptions = {}): Promise<T> {
		return (await this.runFull<T>(command, args, options)).result;
	}

	async runFull<T>(command: string, args: string[] = [], options: RunOptions = {}): Promise<RunResult<T>> {
		try {
			return await this.once<T>(command, args);
		} catch (error) {
			if (options.write && error instanceof BackendError && error.code === "conflict") {
				return await this.once<T>(command, args);
			}
			throw error;
		}
	}

	private once<T>(command: string, args: string[]): Promise<RunResult<T>> {
		const argv = ["--root", this.root, "--json", command, ...args];
		return new Promise((resolve, reject) => {
			execFile(
				this.binary,
				argv,
				{ timeout: this.timeoutMs, maxBuffer: MAX_BUFFER, windowsHide: true, encoding: "utf8" },
				(error, stdout, stderr) => {
					if (error && (error as NodeJS.ErrnoException).code === "ENOENT") {
						reject(new BackendError("spawn", `cannot run ${this.binary}: not found`, command));
						return;
					}
					if (error && error.killed) {
						reject(new BackendError("timeout", `${command} timed out after ${this.timeoutMs} ms`, command));
						return;
					}
					try {
						resolve(parseEnvelope<T>(command, stdout, stderr));
					} catch (parseError) {
						reject(parseError);
					}
				},
			);
		});
	}

	/**
	 * Run a command with `--json --events`. Each NDJSON event line goes to `onEvent`; the single
	 * line with an `ok` field is the final envelope. stdin stays open until the process ends,
	 * because EOF means cancel to the CLI.
	 */
	runEvents<T>(
		command: string,
		args: string[],
		onEvent: (event: ImportEvent) => void,
		options: EventRunOptions = {},
	): EventRun<T> {
		const argv = ["--root", this.root, "--json", "--events",
			...(options.session ? ["--session-stdin"] : []), command, ...args];
		const timeoutMs = options.timeoutMs ?? EVENTS_TIMEOUT_MS;
		const graceMs = options.cancelGraceMs ?? CANCEL_GRACE_MS;
		const child = spawn(this.binary, argv, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
		// A dead child makes writes to stdin fail with EPIPE; the close/error handlers report the real outcome.
		child.stdin.on("error", () => {});

		let settled = false;
		let cancelRequested = false;
		let forced: BackendErrorCode | null = null;
		let cancelTimer: NodeJS.Timeout | undefined;

		const done = new Promise<RunResult<T>>((resolve, reject) => {
			let buffer = "";
			let stderr = "";
			let envelopeLine: string | null = null;
			let badLine: string | null = null;

			const deadline = setTimeout(() => {
				forced = "timeout";
				child.kill("SIGKILL");
			}, timeoutMs);

			const finish = (action: () => void): void => {
				if (settled) return;
				settled = true;
				clearTimeout(deadline);
				clearTimeout(cancelTimer);
				action();
			};

			const handleLine = (raw: string): void => {
				const line = raw.trim();
				if (line === "") return;
				let parsed: unknown;
				try {
					parsed = JSON.parse(line);
				} catch {
					badLine ??= line;
					return;
				}
				if (typeof parsed !== "object" || parsed === null) {
					badLine ??= line;
					return;
				}
				const record = parsed as Record<string, unknown>;
				if (typeof record.ok === "boolean") {
					envelopeLine = line;
				} else if (typeof record.event === "string" && EVENT_NAMES.includes(record.event)) {
					try {
						onEvent(parsed as ImportEvent);
					} catch (error) {
						// A failing UI callback must not break the protocol read loop.
						console.error("fit-tracker: event handler failed", error);
					}
				}
				// Unknown event names are ignored so newer CLIs stay compatible.
			};

			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				buffer += chunk;
				let newline = buffer.indexOf("\n");
				while (newline >= 0) {
					handleLine(buffer.slice(0, newline));
					buffer = buffer.slice(newline + 1);
					newline = buffer.indexOf("\n");
				}
			});
			child.stderr.setEncoding("utf8");
			child.stderr.on("data", (chunk: string) => {
				stderr = (stderr + chunk).slice(-4000);
			});

			child.on("error", (error: NodeJS.ErrnoException) => {
				finish(() =>
					reject(
						error.code === "ENOENT"
							? new BackendError("spawn", `cannot run ${this.binary}: not found`, command)
							: new BackendError("spawn", `cannot run ${this.binary}: ${error.message}`, command),
					),
				);
			});

			child.on("close", () => {
				handleLine(buffer);
				finish(() => {
					if (envelopeLine !== null) {
						try {
							resolve(parseEnvelopeLine<T>(command, envelopeLine));
						} catch (error) {
							reject(error);
						}
					} else if (forced === "timeout") {
						reject(new BackendError("timeout", `${command} timed out after ${timeoutMs} ms`, command));
					} else if (cancelRequested) {
						reject(new BackendError("cancelled", `${command} cancelled`, command));
					} else {
						const detail = stderr.trim() || badLine || "no output";
						reject(new BackendError("protocol", `${command} ended without a result: ${detail}`, command));
					}
				});
			});
		});

		const cancel = (): void => {
			if (settled || cancelRequested) return;
			cancelRequested = true;
			child.stdin.end("cancel\n");
			cancelTimer = setTimeout(() => {
				forced = "cancelled";
				child.kill("SIGKILL");
			}, graceMs);
		};

		if (options.session) child.stdin.write(`${JSON.stringify(options.session)}\n`);
		return { done, cancel };
	}

	async sessionCheck(session: SessionPayload): Promise<{ authenticated: boolean }> {
		const run = this.runEvents<{ authenticated: boolean }>("session-check", [], () => {}, { session });
		return (await run.done).result;
	}

	async moodleCourses(session: SessionPayload, semester: string): Promise<MoodleCoursesResult> {
		return (await this.runEvents<MoodleCoursesResult>(
			"moodle-courses", ["--semester", semester], () => {}, { session },
		).done).result;
	}

	async checkMoodle(session: SessionPayload, url: string, destination: string | null, code: string | null): Promise<CourseCheckResult> {
		const args = ["--url", url];
		if (destination) args.push("--destination", destination);
		if (code) args.push("--code", code);
		return (await this.runEvents<CourseCheckResult>("check-moodle", args, () => {}, { session }).done).result;
	}

	importLive(session: SessionPayload, url: string, destination: string, code: string, onEvent: (event: ImportEvent) => void): EventRun<ImportResult> {
		return this.runEvents<ImportResult>(
			"import-moodle", ["--url", url, "--destination", destination, "--code", code], onEvent, { session },
		);
	}

	/** Links in the subject's imported notes that are not stored locally yet. */
	links(semester: string, code: string): Promise<LinksResult> {
		return this.run<LinksResult>("links", ["--semester", semester, "--subject", code]);
	}

	/** `import-links`: fetch picked links into the course structure; Moodle and FIT website links need `session`. */
	importLinks(
		session: SessionPayload | null,
		semester: string,
		code: string,
		urls: string[],
		onEvent: (event: ImportEvent) => void,
	): EventRun<ImportResult> {
		const args = ["--semester", semester, "--subject", code, "--urls", urls.join(" ")];
		return this.runEvents<ImportResult>("import-links", args, onEvent, session ? { session } : {});
	}

	/** Dry-run `adopt`; writes nothing. `code`/`title` preview a folder without a manifest. */
	adoptPlan(semester: string, folder: string, preview: { code?: string; title?: string } = {}): Promise<AdoptResult> {
		return this.run<AdoptResult>("adopt", adoptArgs({ semester, folder, apply: false, ...preview }));
	}

	/** `adopt --apply`. Not retried on `conflict`: the plan it was based on is stale, so re-plan instead. */
	adoptApply(request: Omit<AdoptRequest, "apply">): Promise<AdoptResult> {
		return this.run<AdoptResult>("adopt", adoptArgs({ ...request, apply: true }));
	}

	/** Streaming, cancellable `adopt` (plan or apply) with scan/index/commit events. */
	adoptEvents(
		request: AdoptRequest,
		onEvent: (event: ImportEvent) => void,
		options?: EventRunOptions,
	): EventRun<AdoptResult> {
		return this.runEvents<AdoptResult>("adopt", adoptArgs(request), onEvent, options);
	}

	/** Import a saved Moodle page (`import-moodle --html`), streaming publish events. */
	importSaved(
		html: string,
		destination: string,
		onEvent: (event: ImportEvent) => void,
		options: EventRunOptions & { code?: string } = {},
	): EventRun<ImportResult> {
		const args = ["--html", html, "--destination", destination];
		if (options.code) args.push("--code", options.code);
		return this.runEvents<ImportResult>("import-moodle", args, onEvent, options);
	}

	listSemesters(): Promise<string[]> {
		return this.run<ListSemestersResult>("list-semesters").then((r) => r.semesters);
	}

	listSubjects(semester: string): Promise<ListSubjectsResult["subjects"]> {
		return this.run<ListSubjectsResult>("list-subjects", ["--semester", semester]).then((r) => r.subjects);
	}

	listSections(semester: string, subject: string): Promise<ListSectionsResult> {
		return this.run<ListSectionsResult>("list-sections", ["--semester", semester, "--subject", subject]);
	}

	listItems(semester: string, subject: string): Promise<ListItemsResult> {
		return this.run<ListItemsResult>("list-items", ["--semester", semester, "--subject", subject]);
	}

	createSubject(semester: string, code: string, title: string): Promise<CreateSubjectResult> {
		return this.run<CreateSubjectResult>(
			"create-subject",
			["--semester", semester, "--code", code, "--title", title],
			{ write: true },
		);
	}

	addSection(semester: string, subject: string, title: string): Promise<AddSectionResult> {
		return this.run<AddSectionResult>(
			"add-section",
			["--semester", semester, "--subject", subject, "--title", title],
			{ write: true },
		);
	}

	addItem(semester: string, subject: string, section: string, kind: ItemKind, title: string): Promise<AddResult> {
		return this.run<AddResult>(
			"add",
			["--semester", semester, "--subject", subject, "--section", section, "--kind", kind, "--title", title],
			{ write: true },
		);
	}

	async addSubtask(ref: ItemRef & { section: string }, title: string, rating?: number): Promise<AddSubtaskResult> {
		const args = [...refArgs(ref), "--title", title];
		if (rating !== undefined) args.push("--rating", String(rating));
		const result = await this.run<AddSubtaskResult>("add-subtask", args, { write: true });
		await this.publishStudyChange(ref);
		return result;
	}

	async rate(ref: ItemRef, rating: number): Promise<RateResult> {
		const result = await this.run<RateResult>("rate", [...refArgs(ref), "--rating", String(rating)], { write: true });
		await this.publishStudyChange(ref);
		return result;
	}

	/** Idempotent: setting the current state again changes nothing. */
	async setDone(ref: ItemRef, done: boolean): Promise<DoneResult> {
		const result = await this.run<DoneResult>("done", [...refArgs(ref), "--set", done ? "true" : "false"], { write: true });
		await this.publishStudyChange(ref);
		return result;
	}

	projectNotes(semester: string, subject: string): Promise<unknown> {
		return this.run("project-notes", ["--semester", semester, "--subject", subject]);
	}

	private async publishStudyChange(ref: ItemRef): Promise<void> {
		await this.projectNotes(ref.semester, ref.subject);
		await this.onStudyChanged?.(ref.semester, ref.subject);
	}
}

function adoptArgs(request: AdoptRequest): string[] {
	const args = ["--semester", request.semester, "--folder", request.folder];
	if (request.apply) args.push("--apply", "--base-sha256", request.baseSha256 ?? "none");
	if (request.code) args.push("--code", request.code);
	if (request.title) args.push("--title", request.title);
	return args;
}

function refArgs(ref: ItemRef): string[] {
	const args = ["--semester", ref.semester, "--subject", ref.subject];
	if (ref.section !== undefined) args.push("--section", ref.section);
	args.push("--item", ref.item);
	return args;
}

const ERROR_CODES: readonly string[] = ["usage", "conflict", "partial", "failed", "cancelled", "auth_expired"];

/** Parse exactly one JSON envelope line from stdout. Throws BackendError on any error. */
export function parseEnvelope<T>(command: string, stdout: string, stderr = ""): RunResult<T> {
	const lines = stdout.split("\n").filter((line) => line.trim() !== "");
	if (lines.length !== 1) {
		const detail = stderr.trim() || stdout.trim() || "no output";
		throw new BackendError("protocol", `expected one JSON line from ${command}, got ${lines.length}: ${detail}`, command);
	}
	return parseEnvelopeLine<T>(command, lines[0]);
}

/** Parse one envelope line (the last line of an `--events` stream, or the only line otherwise). */
export function parseEnvelopeLine<T>(command: string, line: string): RunResult<T> {
	let envelope: Envelope<T>;
	try {
		envelope = JSON.parse(line) as Envelope<T>;
	} catch {
		throw new BackendError("protocol", `invalid JSON from ${command}: ${line.slice(0, 200)}`, command);
	}
	if (typeof envelope !== "object" || envelope === null || typeof envelope.ok !== "boolean") {
		throw new BackendError("protocol", `malformed envelope from ${command}`, command);
	}
	if (envelope.v !== CONTRACT_VERSION) {
		throw new BackendError("protocol", `unsupported contract version ${String(envelope.v)} (expected ${CONTRACT_VERSION})`, command);
	}
	if (!envelope.ok) {
		const code = ERROR_CODES.includes(envelope.error?.code) ? envelope.error.code : "failed";
		throw new BackendError(code, envelope.error?.message ?? "unknown error", envelope.command ?? command, envelope.warnings ?? []);
	}
	return { result: envelope.result, warnings: envelope.warnings ?? [] };
}
