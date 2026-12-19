/** Port of `LiveError` / `Limits` from `src/import/http.rs`. `message` is the Rust `Display`: `stage: code`. */
export class LiveError extends Error {
	readonly stage: string;
	readonly code: string;
	/** Third-party sign-in page a download was redirected to (never requested); not part of the message. */
	readonly signIn: string | null;

	constructor(stage: string, code: string, signIn: string | null = null) {
		super(`${stage}: ${code}`);
		this.name = "LiveError";
		this.stage = stage;
		this.code = code;
		this.signIn = signIn;
	}

	/** The caller asked to stop; the message is `import: cancelled`. */
	static cancelled(): LiveError {
		return new LiveError("import", "cancelled");
	}

	override toString(): string {
		return this.message;
	}
}

import type { FetchType } from "../shared/whitelist";

export interface Limits {
	depth: number;
	maxFileBytes: bigint;
	/** Fetch whitelist (`shared/whitelist`) of live Moodle imports; absent allows everything. */
	hosts?: readonly string[];
	activities?: readonly string[];
	/** Whitelisted page URL rules (hosts or host/path prefixes); absent allows everything. */
	allowUrls?: readonly string[];
	/** Whitelisted togglable content types (`doc`, `web`, `img`, `code`, `video`); absent allows everything. */
	allowTypes?: readonly FetchType[];
	/** Concurrent network requests used during crawling; defaults to a CPU-scaled worker count. */
	concurrency?: number;
	/** Clean fetched file, page, and section names (decode URL escapes, replace underscores, strip Moodle boilerplate). */
	cleanNames?: boolean;
}

const U64_MAX = 0xffff_ffff_ffff_ffffn;
const ISIZE_MAX = 0x7fff_ffff_ffff_ffffn;
const MIB = 1024n * 1024n;

/** `Limits::new`: `options: invalid-file-limit` for 0, overflow of u64 or more than `isize::MAX` bytes. */
export function newLimits(depth: number, maxFileMib: bigint): Limits {
	const bytes = maxFileMib * MIB;
	if (maxFileMib > U64_MAX || bytes > U64_MAX || bytes === 0n || bytes > ISIZE_MAX) {
		throw new LiveError("options", "invalid-file-limit");
	}
	return { depth, maxFileBytes: bytes };
}
