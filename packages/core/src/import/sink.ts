// Port of `src/import/sink.rs`: the output channel of the live, session and web import paths. Nothing under
// `import/live`, `import/session` or `import/web` writes to stdout/stderr; the caller decides whether a line
// becomes terminal text or a JSON envelope warning.

import type { Sink } from "../net/sink";
import type { Diagnostic } from "./model";
import type { ImportSink } from "./saved";

export { countEvent, fileEvent, phaseEvent } from "./saved";

export interface LiveSink extends Sink, ImportSink {
	/** Echoes a diagnostic the `ImportReport` also carries: structured sinks ignore it, terminals print it. */
	echoDiagnostic(diagnostic: Diagnostic): void;
}

/** `safe_display`: drops control characters (Unicode `Cc`) from untrusted text before it reaches a terminal. */
export function safeDisplay(text: string): string {
	return [...text].filter((c) => !/^[\u0000-\u001f\u007f-\u009f]$/.test(c)).join("");
}

/** `Console`: notices to stdout, warnings and diagnostics to stderr. */
export const consoleLiveSink: LiveSink = {
	notice(_code, message) {
		process.stdout.write(`${message}\n`);
	},
	warning(_code, message) {
		process.stderr.write(`${message}\n`);
	},
	echoDiagnostic(d) {
		process.stderr.write(`${safeDisplay(d.source_id)} [${d.code}]: ${safeDisplay(d.message)}\n`);
	},
	event() {},
	cancelled: () => false,
};
