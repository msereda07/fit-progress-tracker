import type { ErrorCode, Warning } from "./contract";

export class EngineError extends Error {
	readonly code: ErrorCode;
	readonly warnings: readonly Warning[];

	constructor(code: ErrorCode, message: string, warnings: readonly Warning[] = []) {
		super(message);
		this.name = "EngineError";
		this.code = code;
		this.warnings = warnings;
	}
}

const USAGE_MESSAGES = new Set(["invalid or repeated option", "option requires a value", "unknown option"]);

/** Machine-readable class of an error message; unknown messages are `failed`. */
export function errorCode(message: string): ErrorCode {
	if (message.includes("import: cancelled") || message.includes("adopt: cancelled")) return "cancelled";
	if (message.includes("changed since read; retry")) return "conflict";
	if (message.includes("partial live import retained") || message.includes("partial web import retained")) return "partial";
	if (["session: expired", "session: login-or-error-page", "cookies: missing-moodle-cookies"].some((m) => message.includes(m))) {
		return "auth_expired";
	}
	if (
		message.startsWith("--") ||
		message.startsWith("missing --") ||
		message.startsWith("unknown command:") ||
		USAGE_MESSAGES.has(message)
	) {
		return "usage";
	}
	return "failed";
}

export function toEngineError(error: unknown): EngineError {
	if (error instanceof EngineError) return error;
	const message = error instanceof Error ? error.message : String(error);
	return new EngineError(errorCode(message), message);
}
