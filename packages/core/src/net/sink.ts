/**
 * Output channel for the live import path (the part of `import/sink.rs` that the transport needs).
 * Nothing under `net` writes to stdout/stderr directly. Phase 5b extends this with events and diagnostics.
 */
export interface Sink {
	/** Informational line (stdout in text mode). Throws when the line cannot be delivered. */
	notice(code: string, message: string): void;
	/** Problem line (stderr in text mode). */
	warning(code: string, message: string): void;
	/** True once the caller asked to stop. */
	cancelled(): boolean;
}

/** Plain terminal output: notices to stdout, warnings to stderr. */
export const consoleSink: Sink = {
	notice(_code, message) {
		process.stdout.write(`${message}\n`);
	},
	warning(_code, message) {
		process.stderr.write(`${message}\n`);
	},
	cancelled() {
		return false;
	},
};
