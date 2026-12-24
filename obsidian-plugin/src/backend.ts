// Facade over the study engine and the import CLI.
//
// Study commands (list-*, create-subject, add*, register, rate, done, adopt, project-notes) run in-process
// through packages/core's Engine and return the shapes the CLI's `--json` printed. Imports and Moodle session
// commands (import-*, links, import-links, session-check, moodle-courses, check-moodle) still spawn a CLI: a
// crash or hang stays out of Obsidian, and cancellation stays kill-based. The CLI is the bundled TS `script`, run
// with Electron's own Node (`process.execPath` + ELECTRON_RUN_AS_NODE=1), else `node` on PATH; an explicit `binary`
// (another CLI build) overrides both. The runtime is chosen once per plugin load by running the script with
// `--probe`; a real command is never retried on another runtime, whatever its outcome.
//
// Must not import "obsidian": it is unit-tested directly in Node.

import { execFile, spawn } from "child_process";
import type { ChildProcessWithoutNullStreams, ExecFileException } from "child_process";
import { basename, dirname, join, resolve } from "path";
import type {
	AddResult,
	AddSectionResult,
	AddSubtaskResult,
	CreateSubjectResult,
	CourseCheckResult,
	AdoptResult,
	DeleteNodeResult,
	DoneResult,
	Envelope,
	ErrorCode,
	ImportEvent,
	ImportResult,
	ItemKind,
	ListItemsResult,
	ListSectionsResult,
	ListSubjectsResult,
	MoodleCoursesResult,
	NextcloudCheckResult,
	NextcloudListResult,
	NextcloudSubjectResult,
	NextcloudSyncResult,
	RateResult,
	RegisterResult,
	RemoveItemResult,
	ScanNodeResult,
	StartPageCatalog,
	Warning,
} from "./contract";
import { CONTRACT_VERSION } from "./contract";
import type { SessionPayload } from "./session-model";
import type { SharePayload } from "./shared-model";
import type { LinksResult } from "./contract";
import { Engine, EngineError } from "../../packages/core/src/engine";
import type { AdoptRequest, ItemRef, ProjectNotesResult } from "../../packages/core/src/engine";
import type { FetchType } from "../../packages/core/src/shared/whitelist";
import { sharedAddress, sharedCode, sharedHome } from "../../packages/core/src/storage/shared";
import { findManifest, selectedManifest, separateLists } from "../../packages/core/src/storage/subjects";
import { WriterQueue } from "./writer-queue";

export type { AdoptRequest, ItemRef };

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
	/** Explicit CLI executable (another CLI build). When empty, the bundled `script` is run instead. */
	binary?: string;
	/** Arguments placed before `--root ...`, after the executable (and after `script` when that is used). */
	prefixArgs?: string[];
	/** Absolute path of the bundled TS CLI (`fpt-cli.mjs`); used when `binary` is empty. */
	script?: string;
	/** Runtime for `script`, tried first with ELECTRON_RUN_AS_NODE=1 (default `process.execPath`). */
	execPath?: string;
	/** Runtime used when the probe fails on `execPath` (default `node` on PATH). */
	nodeCommand?: string;
	root: string;
	/** `--depth` of live Moodle checks and imports; absent means the CLI default. */
	depth?: number;
	/** `--allow-hosts` / `--allow-activities` (legacy) and `--allow-urls` / `--allow-types` (generic crawl). */
	allowHosts?: readonly string[];
	allowActivities?: readonly string[];
	allowUrls?: readonly string[];
	allowTypes?: readonly FetchType[];
	/** Clean fetched file, page, and section names (`--clean-names`). */
	cleanNames?: boolean;
	/** New shared materials go to `Nextcloud/<CODE>` in the workspace, not into the subject's folder (`--separate`). */
	separateShared?: boolean;
	timeoutMs?: number;
	onStudyChanged?: (semester: string, subject: string) => Promise<void>;
	/** Serialises study writes against imports per subject folder. Defaults to one queue shared by every Backend. */
	queue?: WriterQueue;
}

export interface RunOptions {
	/** Write commands are retried once when the CLI reports `conflict`. */
	write?: boolean;
}

export interface RunResult<T> {
	result: T;
	warnings: Warning[];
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
	/** Secrets for the CLI, written to its stdin as one line. */
	session?: SessionPayload | SharePayload;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const EVENTS_TIMEOUT_MS = 30 * 60_000;
/** Lecture recordings of one subject are gigabytes; a stalled connection still times out in the CLI. */
const SHARED_TIMEOUT_MS = 12 * 60 * 60_000;
export const CANCEL_GRACE_MS = 15_000;
const MAX_BUFFER = 64 * 1024 * 1024;
const EVENT_NAMES: readonly string[] = ["phase", "count", "file"];

/** Backends are created per call by the plugin, so the default queue must outlive them. */
const SHARED_QUEUE = new WriterQueue();

/** What `--probe` of the bundled CLI prints; keep in sync with packages/cli/src/cli.ts. */
export const PROBE_OUTPUT = "fit-tracker-cli-probe-ok";
const PROBE_TIMEOUT_MS = 10_000;
/** Errnos meaning "this program cannot be started"; any other failure of a started process is not a launcher problem. */
const SPAWN_ERRNOS: ReadonlySet<string> = new Set(["ENOENT", "EACCES", "ENOEXEC"]);

function isSpawnErrno(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
	return typeof code === "string" && SPAWN_ERRNOS.has(code);
}

/** A runtime that can run the bundled script. */
interface Runtime {
	command: string;
	env?: NodeJS.ProcessEnv;
	/** For error messages. */
	name: string;
}

/** The outcome of probing: the runtime to use, or null with one failure per runtime that was tried. */
interface Choice {
	runtime: Runtime | null;
	failures: string[];
}

/** One way to start the CLI. */
interface Launcher {
	command: string;
	args: string[];
	env?: NodeJS.ProcessEnv;
	name: string;
}

/** Probe results by script and runtimes, kept for the life of the module (that is, of the plugin load). */
const chosen = new Map<string, Promise<Choice>>();

/** Forget every probe result (tests; a plugin reload starts fresh anyway). */
export function resetRuntimeChoice(): void {
	chosen.clear();
}

/** Run `script --probe`; null if the runtime printed the probe reply, else why it cannot be used. */
function probeRuntime(runtime: Runtime, script: string): Promise<string | null> {
	return new Promise((done) => {
		const child = execFile(
			runtime.command,
			[script, "--probe"],
			{ timeout: PROBE_TIMEOUT_MS, maxBuffer: 64 * 1024, windowsHide: true, encoding: "utf8", env: runtime.env },
			(error, stdout, stderr) => {
				if (error) done((error as NodeJS.ErrnoException).code === "ENOENT" ? "not found" : (stderr.trim() || error.message));
				else if (stdout.trim() !== PROBE_OUTPUT) done(stderr.trim() || "exited without the probe reply");
				else done(null);
			},
		);
		// The probe must not wait for, or consume, anything on stdin.
		child.stdin?.end();
	});
}

export class Backend {
	readonly binary: string;
	readonly prefixArgs: readonly string[];
	readonly root: string;
	readonly depth: number | null;
	readonly allowHosts: readonly string[] | null;
	readonly allowActivities: readonly string[] | null;
	readonly allowUrls: readonly string[] | null;
	readonly allowTypes: readonly FetchType[] | null;
	readonly cleanNames: boolean;
	readonly separateShared: boolean;
	readonly timeoutMs: number;
	private readonly engine: Engine;
	private readonly queue: WriterQueue;
	private readonly onStudyChanged: BackendOptions["onStudyChanged"];
	private readonly script: string;
	private readonly execPath: string;
	private readonly nodeCommand: string;

	constructor(options: BackendOptions) {
		this.binary = options.binary?.trim() ?? "";
		this.prefixArgs = options.prefixArgs ?? [];
		this.script = options.script ?? "";
		this.execPath = options.execPath ?? process.execPath;
		this.nodeCommand = options.nodeCommand ?? "node";
		this.root = options.root;
		this.depth = options.depth ?? null;
		this.allowHosts = options.allowHosts ?? null;
		this.allowActivities = options.allowActivities ?? null;
		this.allowUrls = options.allowUrls ?? null;
		this.allowTypes = options.allowTypes ?? null;
		this.cleanNames = Boolean(options.cleanNames);
		this.separateShared = Boolean(options.separateShared);
		this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.queue = options.queue ?? SHARED_QUEUE;
		this.onStudyChanged = options.onStudyChanged;
		// The view refresh is not given to the engine: it must run after the subject's key is released.
		this.engine = new Engine({ root: options.root });
	}

	/** Run a one-shot CLI command (`--json`). Study commands do not go through here: they run in-process. */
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

	private runtimeKey(): string {
		return [this.script, this.execPath, this.nodeCommand].join("\0");
	}

	/** Pick the runtime for the bundled script once (cached): Electron's Node first, then `node`, by probing each. */
	private chooseRuntime(): Promise<Choice> {
		if (this.script === "") return Promise.resolve({ runtime: null, failures: [] });
		const key = this.runtimeKey();
		let pending = chosen.get(key);
		if (pending === undefined) {
			const candidates: Runtime[] = [
				{ command: this.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, name: `${this.execPath} (ELECTRON_RUN_AS_NODE)` },
			];
			if (this.nodeCommand !== this.execPath) candidates.push({ command: this.nodeCommand, name: this.nodeCommand });
			const attempt = (async (): Promise<Choice> => {
				const failures: string[] = [];
				for (const runtime of candidates) {
					const failure = await probeRuntime(runtime, this.script);
					if (failure === null) return { runtime, failures };
					failures.push(`${runtime.name}: ${failure}`);
				}
				return { runtime: null, failures };
			})();
			pending = attempt;
			chosen.set(key, attempt);
			// A failed probe is not remembered: the user may install Node and retry without reloading the plugin.
			void attempt.then((choice) => {
				if (choice.runtime === null && chosen.get(key) === attempt) chosen.delete(key);
			});
		}
		return pending;
	}

	/** The way to start the CLI, or the spawn error to report when there is none. */
	private async launcher(command: string): Promise<Launcher> {
		if (this.binary !== "") return { command: this.binary, args: [...this.prefixArgs], name: this.binary };
		const { runtime, failures } = await this.chooseRuntime();
		if (runtime === null) throw this.spawnError(command, failures);
		return { command: runtime.command, args: [this.script, ...this.prefixArgs], env: runtime.env, name: runtime.name };
	}

	/** A start failure of a chosen runtime: report it and probe again next time. */
	private startFailed(command: string, launcher: Launcher, error: { code?: string | number | null; message: string }): BackendError {
		if (this.binary === "") chosen.delete(this.runtimeKey());
		const reason = error.code === "ENOENT" ? "not found" : error.message;
		return this.spawnError(command, [this.binary === "" ? `${launcher.name}: ${reason}` : reason]);
	}

	/** Error for a CLI that could not be started: `failures` has one entry per runtime that was tried. */
	private spawnError(command: string, failures: string[]): BackendError {
		if (this.binary !== "") {
			return new BackendError("spawn", `cannot run ${this.binary}: ${failures[0] ?? "not found"}`, command);
		}
		const tried = failures.length > 0 ? failures.join("; ") : "no CLI script is configured";
		return new BackendError(
			"spawn",
			`cannot run the bundled CLI (${tried}). Install Node.js 22.19 or newer.`,
			command,
		);
	}

	private async once<T>(command: string, args: string[]): Promise<RunResult<T>> {
		const argv = ["--root", this.root, "--json", command, ...args];
		const launcher = await this.launcher(command);
		const outcome = await new Promise<{ error: ExecFileException | null; stdout: string; stderr: string }>((done) => {
			execFile(
				launcher.command,
				[...launcher.args, ...argv],
				{ timeout: this.timeoutMs, maxBuffer: MAX_BUFFER, windowsHide: true, encoding: "utf8", env: launcher.env },
				(error, stdout, stderr) => done({ error, stdout, stderr }),
			);
		});
		const { error, stdout, stderr } = outcome;
		if (error !== null) {
			if (isSpawnErrno(error)) throw this.startFailed(command, launcher, error);
			if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
				throw new BackendError("protocol", `${command} printed more than ${MAX_BUFFER} bytes`, command);
			}
			if (error.killed === true) throw new BackendError("timeout", `${command} timed out after ${this.timeoutMs} ms`, command);
			if (typeof error.code === "string" && stdout.trim() === "") {
				throw new BackendError("protocol", `${command} failed: ${stderr.trim() || error.message}`, command);
			}
		}
		// Whatever the exit status, a CLI that started has its say; no output at all is a protocol error carrying stderr.
		return parseEnvelope<T>(command, stdout, stderr);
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

		// Undefined until the runtime has been chosen (the first call probes it).
		let child: ChildProcessWithoutNullStreams | undefined;
		let settled = false;
		let cancelRequested = false;
		let forced: BackendErrorCode | null = null;
		let cancelTimer: NodeJS.Timeout | undefined;

		const done = new Promise<RunResult<T>>((resolve, reject) => {
			let envelopeLine: string | null = null;
			let badLine: string | null = null;

			const deadline = setTimeout(() => {
				forced = "timeout";
				child?.kill("SIGKILL");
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

			// Start the CLI on the chosen runtime. Once it has started it is never run again on another one: a crash
			// before the first line is a protocol error carrying stderr, not a missing runtime.
			const launch = async (): Promise<void> => {
				let launcher: Launcher;
				try {
					launcher = await this.launcher(command);
				} catch (error) {
					finish(() => reject(error));
					return;
				}
				if (forced === "timeout") {
					finish(() => reject(new BackendError("timeout", `${command} timed out after ${timeoutMs} ms`, command)));
					return;
				}
				if (cancelRequested) {
					finish(() => reject(new BackendError("cancelled", `${command} cancelled`, command)));
					return;
				}
				const current = spawn(launcher.command, [...launcher.args, ...argv], {
					stdio: ["pipe", "pipe", "pipe"],
					windowsHide: true,
					env: launcher.env,
				});
				child = current;
				// A dead child makes writes to stdin fail with EPIPE; the close/error handlers report the real outcome.
				current.stdin.on("error", () => {});
				let buffer = "";
				let stderr = "";
				let over = false;

				const end = (spawnError: NodeJS.ErrnoException | null): void => {
					if (over) return;
					over = true;
					if (spawnError === null) handleLine(buffer);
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
						} else if (spawnError !== null && isSpawnErrno(spawnError)) {
							reject(this.startFailed(command, launcher, spawnError));
						} else if (spawnError !== null) {
							reject(new BackendError("protocol", `${command} failed: ${spawnError.message}`, command));
						} else {
							const detail = stderr.trim() || badLine || "no output";
							reject(new BackendError("protocol", `${command} ended without a result: ${detail}`, command));
						}
					});
				};

				current.stdout.setEncoding("utf8");
				current.stdout.on("data", (chunk: string) => {
					buffer += chunk;
					let newline = buffer.indexOf("\n");
					while (newline >= 0) {
						handleLine(buffer.slice(0, newline));
						buffer = buffer.slice(newline + 1);
						newline = buffer.indexOf("\n");
					}
				});
				current.stderr.setEncoding("utf8");
				current.stderr.on("data", (chunk: string) => {
					stderr = (stderr + chunk).slice(-4000);
				});
				current.on("error", (error: NodeJS.ErrnoException) => end(error));
				current.on("close", () => end(null));
				if (options.session) current.stdin.write(`${JSON.stringify(options.session)}\n`);
			};
			void launch();
		});

		const cancel = (): void => {
			if (settled || cancelRequested) return;
			cancelRequested = true;
			child?.stdin.end("cancel\n");
			cancelTimer = setTimeout(() => {
				forced = "cancelled";
				child?.kill("SIGKILL");
			}, graceMs);
		};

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
		return (await this.runEvents<CourseCheckResult>("check-moodle", [...args, ...this.limitArgs()], () => {}, { session }).done).result;
	}

	importLive(session: SessionPayload, url: string, destination: string, code: string, onEvent: (event: ImportEvent) => void): EventRun<ImportResult> {
		const args = ["--url", url, "--destination", destination, "--code", code, ...this.limitArgs()];
		return this.lockedEvents(resolve(destination), "import-moodle", () =>
			this.runEvents<ImportResult>("import-moodle", args, onEvent, { session }));
	}

	/** Generic BFS crawl from `url` (or manifest's recorded start URL when `url` is null). */
	crawl(
		session: SessionPayload | null,
		url: string | null,
		destination: string,
		code: string | null,
		title: string | null,
		onEvent: (event: ImportEvent) => void,
	): EventRun<ImportResult> {
		const args = ["--destination", destination, ...this.crawlLimitArgs(true)];
		if (url !== null && url.trim() !== "") args.push("--url", url.trim());
		if (code !== null && code.trim() !== "") args.push("--code", code.trim());
		if (title !== null && title.trim() !== "") args.push("--title", title.trim());
		return this.lockedEvents(resolve(destination), "crawl", () =>
			this.runEvents<ImportResult>("crawl", args, onEvent, session ? { session } : {}));
	}

	/** Import a single out-of-range / gray link node, overriding crawl range and updating its direct children. */
	importNode(
		session: SessionPayload | null,
		semester: string,
		code: string,
		url: string,
		parentId: string | null,
		onEvent: (event: ImportEvent) => void,
	): EventRun<ImportResult> {
		const args = ["--semester", semester, "--subject", code, "--url", url, ...this.crawlLimitArgs(false)];
		if (parentId !== null && parentId.trim() !== "") args.push("--parent", parentId.trim());
		return this.lockedEvents(this.folderOf(semester, code), "import-node", () =>
			this.runEvents<ImportResult>("import-node", args, onEvent, session ? { session } : {}));
	}

	/** Read-only depth-1 preview scan of a clicked node URL (marks newly discovered children). */
	async scanNode(
		session: SessionPayload | null,
		semester: string,
		code: string,
		url: string,
	): Promise<ScanNodeResult> {
		const args = ["--semester", semester, "--subject", code, "--url", url, ...this.crawlLimitArgs(false)];
		return (await this.runEvents<ScanNodeResult>("scan-node", args, () => {}, session ? { session } : {}).done).result;
	}

	/** Probe a start page URL to detect semester -> subject structure (Moodle or generic academic catalog). */
	async probeStartPage(session: SessionPayload | null, url: string): Promise<StartPageCatalog> {
		const args = ["--url", url];
		return (
			await this.runEvents<StartPageCatalog>(
				"probe-start-page",
				args,
				() => {},
				session ? { session, timeoutMs: 20_000 } : { timeoutMs: 20_000 },
			).done
		).result;
	}

	private limitArgs(): string[] {
		const args = this.depth === null ? [] : ["--depth", String(this.depth)];
		if (this.allowHosts !== null) args.push("--allow-hosts", this.allowHosts.join(","));
		if (this.allowActivities !== null) args.push("--allow-activities", this.allowActivities.join(","));
		return args;
	}

	private crawlLimitArgs(includeDepth: boolean): string[] {
		const args: string[] = [];
		if (includeDepth && this.depth !== null) args.push("--depth", String(this.depth));
		if (this.allowUrls !== null) args.push("--allow-urls", this.allowUrls.join(","));
		if (this.allowTypes !== null) args.push("--allow-types", this.allowTypes.join(","));
		if (this.cleanNames) args.push("--clean-names", "true");
		return args;
	}

	/** Which subjects of a semester have a folder in the FIT Nextcloud share, and whether it changed. */
	async nextcloudCheck(share: SharePayload, semester: string): Promise<NextcloudCheckResult> {
		return (await this.runEvents<NextcloudCheckResult>("nextcloud-check", semester === "" ? [] : ["--semester", semester], () => {}, { session: share }).done).result;
	}

	/** Folders and sizes of one subject in the share, and the free disk space. */
	async nextcloudSubject(share: SharePayload, semester: string, code: string): Promise<NextcloudSubjectResult> {
		const args = ["--semester", semester, "--subject", code];
		return (await this.runEvents<NextcloudSubjectResult>("nextcloud-check", args, () => {}, { session: share }).done).result;
	}

	/** Every file the share has for a subject, which need not be in the workspace. */
	async nextcloudList(share: SharePayload, code: string): Promise<NextcloudListResult> {
		return (await this.runEvents<NextcloudListResult>("nextcloud-list", ["--subject", code], () => {}, { session: share }).done).result;
	}

	/** Download new and changed shared files of a subject. Holds only the folder of those: the subject stays editable. */
	nextcloudSync(share: SharePayload, semester: string, code: string, onEvent: (event: ImportEvent) => void): EventRun<NextcloudSyncResult> {
		const args = ["--semester", semester, "--subject", code];
		if (this.allowTypes !== null) args.push("--allow-types", this.allowTypes.join(","));
		if (this.separateShared) args.push("--separate", "true");
		return this.lockedEvents(this.folderOf(semester, sharedAddress(code)), "nextcloud-sync", () =>
			this.runEvents<NextcloudSyncResult>("nextcloud-sync", args, onEvent, { session: share, timeoutMs: SHARED_TIMEOUT_MS }));
	}

	/** False when deleting this item of a shared list would lose an edited file or one that is not from the server. */
	canDownloadAgain(semester: string, subject: string, itemId: string): Promise<boolean> {
		return this.guard("delete-node", () => this.engine.canDownloadAgain(semester, subject, itemId));
	}

	/** Links in the subject's imported notes that are not stored locally yet. Shared files are not imported notes. */
	links(semester: string, code: string): Promise<LinksResult> {
		if (sharedCode(code) !== null) return Promise.resolve({ manifest: "", notes: [] });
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
		return this.lockedEvents(this.folderOf(semester, code), "import-links", () =>
			this.runEvents<ImportResult>("import-links", args, onEvent, session ? { session } : {}));
	}

	/** Dry-run `adopt`; writes nothing. `code`/`title` preview a folder without a manifest. */
	async adoptPlan(semester: string, folder: string, preview: { code?: string; title?: string } = {}): Promise<AdoptResult> {
		return (await this.adoptEvents({ semester, folder, apply: false, ...preview }, () => {}).done).result;
	}

	/** `adopt --apply`. Not retried on `conflict`: the plan it was based on is stale, so re-plan instead. */
	async adoptApply(request: Omit<AdoptRequest, "apply">): Promise<AdoptResult> {
		return (await this.adoptEvents({ ...request, apply: true }, () => {}).done).result;
	}

	/**
	 * Streaming, cancellable `adopt` (plan or apply) with scan/index/commit events, in-process. `apply` writes the
	 * folder's manifest, so it waits for an import of that folder to finish; `cancel()` also ends that wait.
	 */
	adoptEvents(request: AdoptRequest, onEvent: (event: ImportEvent) => void, options: EventRunOptions = {}): EventRun<AdoptResult> {
		const command = "adopt";
		const controller = new AbortController();
		const timeoutMs = options.timeoutMs ?? EVENTS_TIMEOUT_MS;
		const timer = setTimeout(() => {
			controller.abort(new BackendError("timeout", `${command} timed out after ${timeoutMs} ms`, command));
		}, timeoutMs);
		const emit = (event: ImportEvent): void => {
			try {
				onEvent(event);
			} catch (error) {
				// A failing UI callback must not abort the operation.
				console.error("fit-tracker: event handler failed", error);
			}
		};
		const work = (): Promise<AdoptResult> => this.engine.adoptEvents(request, emit, { signal: controller.signal });
		// Deferred by a microtask so the caller holds the run (and can cancel it) before the first event fires.
		const running = request.apply
			? this.queue.run(resolve(this.root, request.folder), work, controller.signal, "adopt")
			: Promise.resolve().then(work);
		const done = running.then(
			(result): RunResult<AdoptResult> => ({ result, warnings: [] }),
			(error: unknown) => {
				const reason: unknown = controller.signal.aborted ? controller.signal.reason : undefined;
				if (reason instanceof BackendError && (error === reason || (error instanceof EngineError && error.code === "cancelled"))) {
					throw reason;
				}
				throw toBackendError(command, error);
			},
		).finally(() => clearTimeout(timer));
		const cancel = (): void => {
			if (!controller.signal.aborted) controller.abort(new BackendError("cancelled", `${command} cancelled`, command));
		};
		return { done, cancel };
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
		return this.lockedEvents(resolve(destination), "import-moodle", () =>
			this.runEvents<ImportResult>("import-moodle", args, onEvent, options));
	}

	listSemesters(): Promise<string[]> {
		return this.guard("list-semesters", () => this.engine.listSemesters());
	}

	listSubjects(semester: string): Promise<ListSubjectsResult["subjects"]> {
		return this.guard("list-subjects", () => this.engine.listSubjects(semester));
	}

	listSections(semester: string, subject: string): Promise<ListSectionsResult> {
		return this.guard("list-sections", () => this.engine.listSections(semester, subject, { persist: this.mayPersist(semester, subject) }));
	}

	/** With its known list file (`manifest`) a subject is only read, so a live view never writes the files it watches. */
	listItems(semester: string, subject: string, manifest?: string): Promise<ListItemsResult> {
		return this.guard("list-items", () =>
			this.engine.listItems(semester, subject, manifest === undefined ? { persist: this.mayPersist(semester, subject) } : { persist: false, manifest }));
	}

	createSubject(semester: string, code: string, title: string): Promise<CreateSubjectResult> {
		return this.guard("create-subject", () => this.engine.createSubject(semester, code, title));
	}

	addSection(semester: string, subject: string, title: string): Promise<AddSectionResult> {
		return this.study("add-section", semester, subject, () => this.engine.addSection(semester, subject, title));
	}

	addItem(semester: string, subject: string, section: string, kind: ItemKind, title: string): Promise<AddResult> {
		return this.study("add", semester, subject, () => this.engine.addItem(semester, subject, section, kind, title));
	}

	/** Register an existing subject-relative file as a note item. */
	register(semester: string, subject: string, section: string, title: string, relative: string): Promise<RegisterResult> {
		return this.study("register", semester, subject, () => this.engine.register(semester, subject, section, title, relative));
	}

	addSubtask(ref: ItemRef & { section: string }, title: string, rating?: number): Promise<AddSubtaskResult> {
		return this.study("add-subtask", ref.semester, ref.subject, () => this.engine.addSubtask(ref, title, rating), true);
	}

	rate(ref: ItemRef, rating: number): Promise<RateResult> {
		return this.study("rate", ref.semester, ref.subject, () => this.engine.rate(ref, rating), true);
	}

	/** Idempotent: setting the current state again changes nothing. */
	setDone(ref: ItemRef, done: boolean): Promise<DoneResult> {
		return this.study("done", ref.semester, ref.subject, () => this.engine.setDone(ref, done), true);
	}

	projectNotes(semester: string, subject: string): Promise<ProjectNotesResult> {
		return this.study("project-notes", semester, subject, () => this.engine.projectNotes(semester, subject));
	}

	/** Graph deletion: delete a node and all descendants, leaving a gray `link` node in place. */
	deleteNode(semester: string, subject: string, targetId: string): Promise<DeleteNodeResult> {
		return this.study("delete-node", semester, subject, () => this.engine.deleteNode(semester, subject, targetId), true);
	}

	/** Inspector removal: remove an item and grandchildren+, replacing item and first children with `link` nodes (or remove a link completely). */
	removeItem(semester: string, subject: string, targetId: string): Promise<RemoveItemResult> {
		return this.study("remove-item", semester, subject, () => this.engine.removeItem(semester, subject, targetId), true);
	}

	/** Codes of the subjects whose shared materials are in `Nextcloud/<CODE>`. None when that folder is not usable. */
	separateCodes(): string[] {
		try {
			return separateLists(this.root).map((path) => basename(path, ".toml"));
		} catch {
			return [];
		}
	}

	/**
	 * The folder of a subject or of its shared materials, for these also before their first download. Null if it cannot
	 * be located. It is the queue key of all writes there, and the `--destination` of the subject's imports.
	 */
	folderOf(semester: string, subject: string): string | null {
		try {
			const code = sharedCode(subject);
			if (code === null) return dirname(resolve(selectedManifest(this.root, semester, subject)));
			const own = findManifest(this.root, semester, code);
			return resolve(sharedHome(this.root, own === undefined ? null : dirname(own), code, this.separateShared));
		} catch {
			return null;
		}
	}

	/** An in-process command that only reads (or creates something new), with engine errors mapped to BackendError. */
	private async guard<T>(command: string, task: () => Promise<T>): Promise<T> {
		try {
			return await task();
		} catch (error) {
			throw toBackendError(command, error);
		}
	}

	/**
	 * Listing may rewrite the manifest's derived progress lines; it must not while an import (or adopt) holds the
	 * subject, because that would make the import fail with `changed since read`.
	 */
	private mayPersist(semester: string, subject: string): boolean {
		const key = this.folderOf(semester, subject);
		return key === null || !this.queue.isHeld(key);
	}

	/**
	 * A subject write. It is rejected at once (`conflict`) while an import or adopt of the same subject is running or
	 * queued, instead of waiting for it with no timeout and no way to cancel; it waits only for earlier study writes.
	 * Engine retries a `conflict` of the manifest once. `notify` runs the view refresh after the key is released, and
	 * a failing refresh is logged, never reported as a failed write.
	 */
	private async study<T>(command: string, semester: string, subject: string, task: () => Promise<T>, notify = false): Promise<T> {
		const key = this.folderOf(semester, subject);
		const running = key === null ? undefined : this.queue.tags(key).find((tag) => tag === "import" || tag === "adopt");
		if (running !== undefined) {
			throw new BackendError("conflict", `${running} of ${subject} is running; try again when it finishes`, command);
		}
		const result = await this.guard(command, () => (key === null ? task() : this.queue.run(key, task, undefined, "study")));
		if (notify) {
			try {
				await this.onStudyChanged?.(semester, subject);
			} catch (error) {
				console.error("fit-tracker: view refresh failed", error);
			}
		}
		return result;
	}

	/**
	 * Start a spawned import while holding `key`; the key is released when the process settles. If another
	 * import or a study write holds it, the spawn waits its turn and `cancel()` ends the wait.
	 */
	private lockedEvents<T>(key: string | null, command: string, start: () => EventRun<T>): EventRun<T> {
		if (key === null) return start();
		const release = this.queue.tryAcquire(key, "import");
		if (release) {
			let run: EventRun<T>;
			try {
				run = start();
			} catch (error) {
				release();
				throw error;
			}
			return { done: run.done.finally(release), cancel: () => run.cancel() };
		}
		const waiting = new AbortController();
		let started: EventRun<T> | null = null;
		const done = this.queue.acquire(key, waiting.signal, "import").then((granted) => {
			try {
				started = start();
			} catch (error) {
				granted();
				throw error;
			}
			return started.done.finally(granted);
		});
		const cancel = (): void => {
			if (started) started.cancel();
			else waiting.abort(new BackendError("cancelled", `${command} cancelled`, command));
		};
		return { done, cancel };
	}
}

/** Engine errors keep their contract code; anything else (a view refresh callback, say) passes through unchanged. */
export function toBackendError(command: string, error: unknown): unknown {
	if (error instanceof EngineError) return new BackendError(error.code, error.message, command, error.warnings);
	return error;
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
