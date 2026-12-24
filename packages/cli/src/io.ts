// Process I/O for the CLI: output sink, stdin line reader (shell prompts) and the cancel watcher.

import type { Diagnostic } from "@fpt/core/src/import/model";
import { consoleLiveSink, type LiveSink } from "@fpt/core/src/import/sink";
import { parsePayloadLine, readPayloadLine, type SessionPayload } from "@fpt/core/src/net/session-payload";
import { parseSharePayload, type SharePayload } from "@fpt/core/src/net/share-payload";
import { INVALID_UTF8 } from "@fpt/core/src/storage/workspace";
import { rustTrim } from "./args";

export interface Warning {
	source_id: string;
	code: string;
	message: string;
}

export function writeOut(text: string): void {
	process.stdout.write(text);
}

export function writeErr(text: string): void {
	process.stderr.write(text);
}

/** Resolves once everything written so far has reached the OS. */
export function drain(stream: NodeJS.WriteStream): Promise<void> {
	return new Promise((resolve) => stream.write("", () => resolve()));
}

/**
 * Command output: text lines print immediately; JSON mode collects one result object. As the live-import sink
 * (Rust `impl Sink for Out`), notices and warnings become terminal text or envelope warnings.
 */
export class Out implements LiveSink {
	result: unknown = null;
	readonly warnings: Warning[] = [];
	/** `--json --events`: progress events go to stdout ahead of the envelope. */
	events = false;
	/** `--session-stdin`: the first stdin line is the Moodle cookie or Nextcloud share payload. */
	sessionStdin = false;
	/** Aborted by the stdin watcher on a `cancel` line, EOF or a read error. */
	readonly abort = new AbortController();

	constructor(readonly json: boolean) {}

	line(text: string): void {
		if (!this.json) writeOut(`${text}\n`);
	}

	pushWarning(code: string, message: string): void {
		this.warnings.push({ source_id: "", code, message });
	}

	diagnostics(diagnostics: readonly Warning[], echoText: boolean): void {
		for (const d of diagnostics) {
			if (this.json) this.warnings.push({ source_id: d.source_id, code: d.code, message: d.message });
			else if (echoText) writeErr(`${d.source_id} [${d.code}]: ${d.message}\n`);
		}
	}

	event(event: unknown): void {
		if (this.events) writeOut(`${JSON.stringify(event)}\n`);
	}

	notice(code: string, message: string): void {
		if (this.json) this.pushWarning(code, message);
		else consoleLiveSink.notice(code, message);
	}

	warning(code: string, message: string): void {
		if (this.json) this.pushWarning(code, message);
		else consoleLiveSink.warning(code, message);
	}

	/** `reportImport` already records report diagnostics as warnings in JSON mode. */
	echoDiagnostic(diagnostic: Diagnostic): void {
		if (!this.json) consoleLiveSink.echoDiagnostic(diagnostic);
	}

	cancelled(): boolean {
		return this.abort.signal.aborted;
	}

	sessionPayload(command: string): Promise<SessionPayload> {
		return this.payload(command, parsePayloadLine);
	}

	sharePayload(command: string): Promise<SharePayload> {
		return this.payload(command, parseSharePayload);
	}

	/** Reads the payload line, then hands the rest of stdin to the cancel watcher. */
	private async payload<T>(command: string, parse: (line: Uint8Array) => T): Promise<T> {
		if (!this.sessionStdin) throw new Error(`--session-stdin is required for ${command}`);
		const payload = await readPayloadLine(process.stdin, parse);
		if (this.events) watchStdin(this);
		return payload;
	}
}

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Splits a byte stream into lines like Rust `read_line`: a line that is not valid UTF-8 is delivered as an
 * `Error` (`stream did not contain valid UTF-8`) instead of being repaired with U+FFFD.
 */
function lineFeeder(emit: (line: string | Error) => void): { write(chunk: Buffer): void; end(): void } {
	let pending = Buffer.alloc(0);
	const decode = (bytes: Uint8Array): string | Error => {
		try {
			return STRICT_UTF8.decode(bytes);
		} catch {
			return new Error(INVALID_UTF8);
		}
	};
	return {
		write(chunk) {
			pending = Buffer.concat([pending, chunk]);
			for (let newline = pending.indexOf(0x0a); newline >= 0; newline = pending.indexOf(0x0a)) {
				const line = pending.subarray(0, newline);
				pending = pending.subarray(newline + 1);
				emit(decode(line));
			}
		},
		end() {
			if (pending.length > 0) emit(decode(pending));
			pending = Buffer.alloc(0);
		},
	};
}

/** Aborts `out.abort` on a `cancel` line, EOF, a read error or a line that is not UTF-8. Only started for `--json --events`. */
export function watchStdin(out: Pick<Out, "abort">, stdin: NodeJS.ReadableStream = process.stdin): void {
	const stop = (): void => out.abort.abort();
	try {
		let finished = false;
		const feeder = lineFeeder((line) => {
			if (finished) return;
			if (line instanceof Error || rustTrim(line) === "cancel") {
				finished = true;
				stdin.off("data", onData);
				stdin.pause();
				stop();
			}
		});
		const onData = (chunk: Buffer): void => feeder.write(chunk);
		stdin.on("data", onData);
		stdin.once("end", stop);
		stdin.once("error", stop);
		stdin.once("close", stop);
		// readPayload pauses stdin after the payload line; a paused stream never emits `data`, so resume it.
		stdin.resume();
	} catch {
		stop();
	}
}

/** Line-at-a-time stdin reader for the interactive shell (Rust `read_line`). */
export class StdinLines {
	private readonly lines: (string | Error)[] = [];
	private ended = false;
	private waiter: { resolve: (line: string | null) => void; reject: (error: Error) => void } | undefined;

	constructor(stream: NodeJS.ReadableStream = process.stdin) {
		const feeder = lineFeeder((line) => {
			this.lines.push(line);
			this.flush();
		});
		stream.on("data", (chunk: Buffer) => feeder.write(chunk));
		const end = (): void => {
			if (this.ended) return;
			feeder.end();
			this.ended = true;
			this.flush();
		};
		stream.on("end", end);
		stream.on("error", end);
		stream.on("close", end);
	}

	private flush(): void {
		if (this.waiter === undefined) return;
		const next = this.lines.shift();
		if (next === undefined && !this.ended) return;
		const waiter = this.waiter;
		this.waiter = undefined;
		if (next instanceof Error) waiter.reject(next);
		else waiter.resolve(next ?? null);
	}

	/** The next line without its terminator; `null` at end of input; rejects when the line is not valid UTF-8. */
	next(): Promise<string | null> {
		return new Promise((resolve, reject) => {
			this.waiter = { resolve, reject };
			this.flush();
		});
	}
}
