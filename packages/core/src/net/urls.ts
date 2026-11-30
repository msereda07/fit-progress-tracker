// The transport's URL helpers: thin `null`-returning adapters over the Phase 3 ports in `shared/url` and
// `import/markdown`, so the transport and the import pipeline share one implementation of each rule.

import { fileNameOfUrl } from "../import/markdown";
import { cleanUrl as sharedCleanUrl, decodeSegment, endpointId as sharedEndpointId } from "../shared/url";

/** Port of `moodle::clean_url`: null for control characters, non-http(s), credentials or secret-looking query keys. */
export function cleanUrl(base: string, href: string): string | null {
	return sharedCleanUrl(base, href) ?? null;
}

/** True when the URL text carries a fragment (`#` alone counts, like `Url::fragment().is_some()`). */
export function hasFragment(url: URL): boolean {
	return url.href.includes("#");
}

/** Port of `moodle::endpoint_id`: the single numeric `id` query value of an exact endpoint path. */
export function endpointId(input: string, path: string): string | null {
	return sharedEndpointId(input, path) ?? null;
}

/** Port of `markdown::decode`: strict percent-decoding that must yield UTF-8. */
export function percentDecode(s: string): string | null {
	return decodeSegment(s) ?? null;
}

/** Port of `markdown::file_name`: the decoded last path segment, when it is a safe file name. */
export function fileName(url: string): string | null {
	return fileNameOfUrl(url) ?? null;
}
