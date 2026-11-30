// The transport's HTML checks, on the Phase 3 html5ever-compatible parse (`import/dom`) and the ported
// `moodle::resource_download_url`, so the transport and the import pipeline read pages the same way.

import { attr, parseDocument, select, selectFirst } from "../import/dom";
import { resourceDownloadUrl as moodleResourceDownloadUrl } from "../import/moodle";
import { cleanUrl } from "./urls";

const REJECTED = ".loginform, form[action*='/login/'], .errorbox, body#page-login-index, body#page-error";
const LOGIN = ".loginform, form[action*='/login/'], body#page-login-index";

/** Port of `rejected_html`: a Moodle login or error page. */
export function rejectedHtml(html: string): boolean {
	return selectFirst(parseDocument(html).doc, REJECTED) !== undefined;
}

/** Port of `login_html`. */
export function loginHtml(html: string): boolean {
	return selectFirst(parseDocument(html).doc, LOGIN) !== undefined;
}

/** Thrown by `resourceDownloadUrl`; `reason` is the Rust `Err(String)`. */
export class ResourceViewerError extends Error {
	readonly reason: "login-or-error-page" | "unexpected-html";
	constructor(reason: "login-or-error-page" | "unexpected-html") {
		super(reason);
		this.name = "ResourceViewerError";
		this.reason = reason;
	}
}

/**
 * Port of `moodle::resource_download_url`: the single `/pluginfile.php` link of a `mod/resource` viewer page
 * bound to the requested module id and the same origin.
 */
export function resourceDownloadUrl(html: string, source: URL): URL {
	try {
		return new URL(moodleResourceDownloadUrl(html, source.href));
	} catch (error) {
		throw new ResourceViewerError(error instanceof Error && error.message === "login-or-error-page" ? "login-or-error-page" : "unexpected-html");
	}
}

/** `.urlworkaround a[href]` targets of a Moodle URL-activity page, cleaned against `base`. */
export function urlWorkaroundLinks(html: string, base: string): URL[] {
	const found: URL[] = [];
	for (const a of select(parseDocument(html).doc, ".urlworkaround a[href]")) {
		const cleaned = cleanUrl(base, attr(a, "href") as string);
		if (cleaned === null) continue;
		try {
			found.push(new URL(cleaned));
		} catch {
			// not a URL
		}
	}
	return found;
}
