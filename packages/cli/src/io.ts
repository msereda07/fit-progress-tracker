// Process I/O for the CLI: output sink, stdin line reader (shell prompts) and the cancel watcher.

import { StringDecoder } from "node:string_decoder";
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

/** Command output: text lines print immediately; JSON mode collects one result object. */
export class Out {
	result: unknown = null;
	readonly warnings: Warning[] = [];
	/** `--json --events`: progress events go to stdout ahead of the envelope. */
	events = false;
	/** `--session-stdin`: the first stdin line is the Moodle cookie payload. */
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

	/** Moodle session payload line. The payload reader belongs to the session phase. */
	sessionPayload(command: string): never {
		if (!this.sessionStdin) throw new Error(`--session-stdin is required for ${command}`);
		// When ported: read the payload line, then call `watchStdin(this)` if `events` is set,
		// so cancel lines are only consumed after the payload.
		throw notPorted(command);
	}
}

export function notPorted(command: string): Error {
	return new Error(`${command}: not yet ported to TypeScript`);
}

/** Aborts `out.abort` on a `cancel` line, EOF or a read error. Only started for `--json --events`. */
export function watchStdin(out: Out): void {
	const stop = (): void => out.abort.abort();
	try {
		const stdin = process.stdin;
		const decoder = new StringDecoder("utf8");
		let buffer = "";
		const onData = (chunk: Buffer): void => {
			buffer += decoder.write(chunk);
			let newline = buffer.indexOf("\n");
			while (newline >= 0) {
				const line = buffer.slice(0, newline);
				buffer = buffer.slice(newline + 1);
				if (rustTrim(line) === "cancel") {
					stdin.off("data", onData);
					stdin.pause();
					stop();
					return;
				}
				newline = buffer.indexOf("\n");
			}
		};
		stdin.on("data", onData);
		stdin.once("end", stop);
		stdin.once("error", stop);
		stdin.once("close", stop);
	} catch {
		stop();
	}
}

/** Line-at-a-time stdin reader for the interactive shell (Rust `read_line`). */
export class StdinLines {
	private readonly lines: string[] = [];
	private buffer = "";
	private ended = false;
	private waiter: ((line: string | null) => void) | undefined;
	private readonly decoder = new StringDecoder("utf8");

	constructor(stream: NodeJS.ReadableStream = process.stdin) {
		stream.on("data", (chunk: Buffer) => {
			this.buffer += this.decoder.write(chunk);
			let newline = this.buffer.indexOf("\n");
			while (newline >= 0) {
				this.lines.push(this.buffer.slice(0, newline));
				this.buffer = this.buffer.slice(newline + 1);
				newline = this.buffer.indexOf("\n");
			}
			this.flush();
		});
		const end = (): void => {
			if (this.ended) return;
			this.buffer += this.decoder.end();
			if (this.buffer !== "") this.lines.push(this.buffer);
			this.buffer = "";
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
		if (next !== undefined) {
			const waiter = this.waiter;
			this.waiter = undefined;
			waiter(next);
		} else if (this.ended) {
			const waiter = this.waiter;
			this.waiter = undefined;
			waiter(null);
		}
	}

	/** The next line without its terminator; `null` at end of input. */
	next(): Promise<string | null> {
		return new Promise((resolve) => {
			this.waiter = resolve;
			this.flush();
		});
	}
}
