// Shared pieces of the Phase 5b unit ports: the Rust `RecordingSink` and the course fixtures.
import type { Diagnostic } from "../src/import/model";
import type { LiveSink } from "../src/import/sink";

/** Rust `RecordingSink`: records events; reports cancellation once `cancelAfterFiles` file events were seen. */
export class RecordingSink implements LiveSink {
	readonly events: any[] = [];
	readonly warnings: [string, string][] = [];
	readonly notices: [string, string][] = [];
	readonly echoed: Diagnostic[] = [];

	constructor(readonly cancelAfterFiles: number | null = null) {}

	notice(code: string, message: string): void {
		this.notices.push([code, message]);
	}
	warning(code: string, message: string): void {
		this.warnings.push([code, message]);
	}
	echoDiagnostic(d: Diagnostic): void {
		this.echoed.push(d);
	}
	event(event: unknown): void {
		this.events.push(event);
	}
	cancelled(): boolean {
		return this.cancelAfterFiles !== null && this.events.filter((e) => e.event === "file").length >= this.cancelAfterFiles;
	}
}
