import type { SharedRequest } from "../import/nextcloud";
import { shareToken } from "../shared/nextcloud";
import { payloadObject } from "./session-payload";

/** The `--session-stdin` line of the `nextcloud-*` commands. No error message quotes the link. */
export interface SharePayload extends SharedRequest {
	token: string;
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");

/** `{"v":1,"share":"<link>"}` with optional `skip`, `recordings`, `only` and `full` (see `SharedRequest`). */
export function parseSharePayload(line: Uint8Array): SharePayload {
	const { share, skip = [], recordings = false, only, full = false } = payloadObject(line, ["share", "skip", "recordings", "only", "full"]);
	const token = typeof share === "string" ? shareToken(share) : null;
	if (token === null) throw new Error("nextcloud: link-invalid");
	if (!strings(skip) || (only !== undefined && !strings(only)) || typeof recordings !== "boolean" || typeof full !== "boolean") {
		throw new Error("--session-stdin: invalid nextcloud options");
	}
	return { token, skip, recordings, full, ...(only === undefined ? {} : { only }) };
}
