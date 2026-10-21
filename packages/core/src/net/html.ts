import * as cheerio from "cheerio";
import { cleanUrl, endpointId } from "./urls";

const REJECTED = ".loginform, form[action*='/login/'], .errorbox, body#page-login-index, body#page-error";
const LOGIN = ".loginform, form[action*='/login/'], body#page-login-index";

/** Port of `rejected_html`: a Moodle login or error page. */
export function rejectedHtml(html: string): boolean {
	return cheerio.load(html)(REJECTED).length > 0;
}

/** Port of `login_html`. */
export function loginHtml(html: string): boolean {
	return cheerio.load(html)(LOGIN).length > 0;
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
	const $ = cheerio.load(html);
	if ($(".loginform, form[action*='/login/'], .errorbox, #page-error").length > 0) {
		throw new ResourceViewerError("login-or-error-page");
	}
	const module = endpointId(source.href, "/mod/resource/view.php");
	if (module === null) throw new ResourceViewerError("unexpected-html");
	const body = $("body").first();
	let marker: string | undefined;
	for (const cls of (body.attr("class") ?? "").split(/[ \t\n\f\r]+/)) {
		if (cls.startsWith("cmid-") && /^[0-9]+$/.test(cls.slice(5))) {
			marker = cls.slice(5);
			break;
		}
	}
	if (marker !== module || body.attr("id") !== "page-mod-resource-view") throw new ResourceViewerError("unexpected-html");
	const links = new Set<string>();
	for (const a of $("#region-main .resourceworkaround a[href]").toArray()) {
		const cleaned = cleanUrl(source.href, $(a).attr("href") as string);
		if (cleaned !== null) links.add(cleaned);
	}
	if (links.size !== 1) throw new ResourceViewerError("unexpected-html");
	let url: URL;
	try {
		url = new URL([...links][0] as string);
	} catch {
		throw new ResourceViewerError("unexpected-html");
	}
	if (url.origin !== source.origin || (url.pathname !== "/pluginfile.php" && !url.pathname.startsWith("/pluginfile.php/"))) {
		throw new ResourceViewerError("unexpected-html");
	}
	return url;
}

/** `.urlworkaround a[href]` targets of a Moodle URL-activity page, cleaned against `base`. */
export function urlWorkaroundLinks(html: string, base: string): URL[] {
	const $ = cheerio.load(html);
	const found: URL[] = [];
	for (const a of $(".urlworkaround a[href]").toArray()) {
		const cleaned = cleanUrl(base, $(a).attr("href") as string);
		if (cleaned === null) continue;
		try {
			found.push(new URL(cleaned));
		} catch {
			// not a URL
		}
	}
	return found;
}
