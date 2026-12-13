// Fetch configuration and whitelists: start page, allowed page URLs (hosts or host/path prefixes),
// togglable content types (doc, web, img, code, video), and graph link type classification.
// Shared by the CLI, the generic crawler, storage and the Obsidian plugin.

/** Default start page URL for crawling (FIT VUT Moodle front page). */
export const DEFAULT_START_PAGE = "https://moodle.vut.cz/local/customfrontpage/index.php";

/** Default whitelisted page URL rules; host-only rules match the host and its subdomains. */
export const DEFAULT_ALLOWED_URLS: readonly string[] = ["moodle.vut.cz", "fit.vut.cz", "fit.vutbr.cz"];

/** Alias kept for backwards compatibility with older callers. */
export const DEFAULT_HOSTS: readonly string[] = DEFAULT_ALLOWED_URLS;

/** Togglable resource types the crawler can fetch automatically. */
export const FETCH_TYPES = ["doc", "web", "img", "code", "video"] as const;
export type FetchType = (typeof FETCH_TYPES)[number];

/** All node types shown on the study graph: the 5 fetch types plus `link` (unfetched / deleted-to-link). */
export const CONTENT_TYPES = ["doc", "web", "img", "code", "video", "link"] as const;
export type GraphContentType = (typeof CONTENT_TYPES)[number];

/** All togglable types enabled by default. */
export const DEFAULT_ALLOWED_TYPES: readonly FetchType[] = [...FETCH_TYPES];

/** UI metadata for each fetch type (label and description). */
export const TYPE_META: Readonly<Record<FetchType, { label: string; desc: string }>> = {
	doc: { label: "Docs", desc: "PDF, DOCX, PPTX, ODT, TXT, and spreadsheets" },
	web: { label: "Web", desc: "HTML pages and linked articles" },
	img: { label: "Images", desc: "PNG, JPG, SVG, WEBP, GIF, and diagrams" },
	code: { label: "Code", desc: "Source files, scripts, notebooks, configs, and archives" },
	video: { label: "Video", desc: "MP4, WEBM, MKV, and YouTube / Vimeo links" },
};

/** Legacy Moodle activity whitelist kept for backwards compatibility. */
export const FETCHED_ACTIVITIES: readonly string[] = ["page", "folder", "assign", "url"];

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);

const DOC_EXTENSIONS = new Set([
	"pdf", "doc", "docx", "ppt", "pptx", "odt", "odp", "rtf", "txt", "tex", "xls", "xlsx", "ods", "csv", "key", "epub",
]);

const IMG_EXTENSIONS = new Set([
	"png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "ico", "avif", "tif", "tiff",
]);

const CODE_EXTENSIONS = new Set([
	"c", "h", "cc", "cpp", "cxx", "hpp", "py", "js", "mjs", "cjs", "ts", "tsx", "jsx", "java", "kt", "m",
	"vhd", "vhdl", "v", "sv", "rs", "go", "hs", "sh", "bash", "zsh", "asm", "s", "sql", "json", "yaml", "yml",
	"toml", "xml", "css", "scss", "ipynb", "rb", "pl", "lua", "r", "cs", "swift", "zig", "cmake",
	"zip", "tar", "gz", "tgz", "7z", "rar", "bz2", "xz",
]);

const VIDEO_EXTENSIONS = new Set([
	"mp4", "webm", "mkv", "mov", "avi", "m4v", "ogv", "flv", "wmv",
]);

const WEB_EXTENSIONS = new Set([
	"html", "htm", "php", "shtml", "xhtml", "asp", "aspx", "jsp", "cgi",
]);

/** Validates and normalizes a start page URL (http/https, fragment dropped); undefined when invalid. */
export function normalizeStartPage(input: string): string | undefined {
	const text = input.trim();
	if (text === "") return undefined;
	let url: URL;
	try {
		url = new URL(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text) ? text : `https://${text}`);
	} catch {
		return undefined;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
	const host = url.hostname.toLowerCase().replace(/\.$/, "");
	if (!HOST.test(host)) return undefined;
	url.hash = "";
	return url.href;
}

/** A host entry as typed: case, surrounding space, a scheme, a path or a port are dropped; undefined when it is no host. */
export function normalizeHost(input: string): string | undefined {
	const text = input.trim().toLowerCase();
	if (text === "") return undefined;
	let host: string;
	try {
		host = new URL(text.includes("://") ? text : `https://${text}`).hostname;
	} catch {
		return undefined;
	}
	host = host.replace(/\.$/, "");
	return HOST.test(host) ? host : undefined;
}

/**
 * Normalizes a page URL whitelist rule: accepts either a host (`fit.vut.cz`) or a URL prefix
 * (`https://www.fit.vut.cz/study/course/IAL/`). Scheme, port, query and fragment are dropped; a non-root path
 * prefix is preserved without trailing slash (`www.fit.vut.cz/study/course/IAL`).
 */
export function normalizeUrlRule(input: string): string | undefined {
	const text = input.trim();
	if (text === "") return undefined;
	if (/\s/.test(text)) return undefined;
	let url: URL;
	try {
		url = new URL(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text) ? text : `https://${text}`);
	} catch {
		return undefined;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
	const host = url.hostname.toLowerCase().replace(/\.$/, "");
	if (!HOST.test(host)) return undefined;
	const path = url.pathname.replace(/\/+$/, "");
	return path === "" ? host : `${host}${path}`;
}

/** Whether `url` matches any whitelisted URL rule (host + subdomains, plus optional path prefix); undefined allows all. */
export function urlAllowed(rules: readonly string[] | undefined, url: URL): boolean {
	if (rules === undefined) return true;
	const host = url.hostname.toLowerCase().replace(/\.$/, "");
	const pathname = url.pathname;
	return rules.some((rule) => {
		const slash = rule.indexOf("/");
		const ruleHost = (slash < 0 ? rule : rule.slice(0, slash)).toLowerCase();
		const rulePath = slash < 0 ? "" : rule.slice(slash);
		if (host !== ruleHost && !host.endsWith(`.${ruleHost}`)) return false;
		if (rulePath === "") return true;
		const prefix = rulePath.endsWith("/") ? rulePath : `${rulePath}/`;
		return pathname === rulePath || pathname.startsWith(prefix);
	});
}

/** Normalizes a fetch content type (`doc`, `web`, `img`, `code`, `video`); undefined otherwise. */
export function normalizeType(input: string): FetchType | undefined {
	const text = input.trim().toLowerCase();
	if (text === "image" || text === "images") return "img";
	if (text === "document" || text === "documents" || text === "pdf" || text === "docx" || text === "pptx") return "doc";
	if (text === "page" || text === "html") return "web";
	if (text === "videos") return "video";
	return (FETCH_TYPES as readonly string[]).includes(text) ? (text as FetchType) : undefined;
}

/** Whether a resource of `type` may be fetched automatically; undefined allows all types. */
export function typeAllowed(types: readonly FetchType[] | undefined, type: FetchType): boolean {
	return types === undefined || types.includes(type);
}

/** Normalizes any graph content type (`doc`, `web`, `img`, `code`, `video`, `link`). */
export function normalizeContentType(input: string): GraphContentType | undefined {
	const text = input.trim().toLowerCase();
	if (text === "link" || text === "external") return "link";
	return normalizeType(text);
}

function extensionOf(pathOrName: string): string {
	const clean = pathOrName.split("?")[0]?.split("#")[0] ?? "";
	const last = clean.slice(clean.lastIndexOf("/") + 1);
	const dot = last.lastIndexOf(".");
	return dot <= 0 ? "" : last.slice(dot + 1).toLowerCase();
}

/** Classifies a MIME content type into one of the 5 fetch types, or undefined if indeterminate. */
export function classifyMime(mime: string | undefined): FetchType | undefined {
	if (!mime) return undefined;
	const m = mime.split(";")[0]?.trim().toLowerCase() ?? "";
	if (m === "" || m === "application/octet-stream") return undefined;
	if (m === "text/html" || m === "application/xhtml+xml") return "web";
	if (m.startsWith("image/")) return "img";
	if (m.startsWith("video/")) return "video";
	if (
		m === "application/pdf" ||
		m === "application/msword" ||
		m === "application/rtf" ||
		m === "application/epub+zip" ||
		m === "text/plain" ||
		m === "text/csv" ||
		m === "text/markdown" ||
		m.startsWith("application/vnd.openxmlformats-officedocument.") ||
		m.startsWith("application/vnd.ms-") ||
		m.startsWith("application/vnd.oasis.opendocument.")
	) {
		return "doc";
	}
	if (
		m === "application/javascript" ||
		m === "text/javascript" ||
		m === "application/json" ||
		m === "application/xml" ||
		m === "text/xml" ||
		m === "text/css" ||
		m === "application/x-sh" ||
		m === "application/zip" ||
		m === "application/gzip" ||
		m === "application/x-tar" ||
		m.startsWith("text/x-")
	) {
		return "code";
	}
	return undefined;
}

/** Classifies a file extension into one of the 5 fetch types, or undefined if unknown. */
export function classifyExtension(ext: string): FetchType | undefined {
	const e = ext.toLowerCase();
	if (e === "") return undefined;
	if (DOC_EXTENSIONS.has(e)) return "doc";
	if (IMG_EXTENSIONS.has(e)) return "img";
	if (CODE_EXTENSIONS.has(e)) return "code";
	if (VIDEO_EXTENSIONS.has(e)) return "video";
	if (WEB_EXTENSIONS.has(e)) return "web";
	return undefined;
}

/** Classifies a URL (plus optional MIME type or filename) into one of the 5 fetch types. */
export function classifyUrl(url: URL, contentType?: string, filename?: string): FetchType {
	const mime = contentType?.split(";")[0]?.trim().toLowerCase();
	const byName = filename ? classifyExtension(extensionOf(filename)) : undefined;
	const ext = extensionOf(url.pathname);
	const byExt = classifyExtension(ext);
	if (mime === "text/plain" && (byName === "code" || byExt === "code")) return "code";
	const byMime = classifyMime(contentType);
	if (byMime !== undefined) return byMime;
	if (byName !== undefined) return byName;
	const host = url.hostname.toLowerCase();
	if (/(^|\.)(youtube\.com|youtu\.be|vimeo\.com)$/.test(host)) return "video";
	if (host === "colab.research.google.com") return "code";
	if (byExt !== undefined) return byExt;
	// Extensionless URLs (including Moodle `/course/view.php`, `/mod/.../view.php`, etc.) are treated as web pages until MIME says otherwise.
	return ext === "" ? "web" : "doc";
}

/** Classifies a local file path and/or source URL into one of the 6 graph content types. */
export function classifyPath(path: string | null, url?: string | null): GraphContentType {
	if (path !== null) {
		const ext = extensionOf(path);
		if (ext === "md") {
			if (url) {
				try {
					return classifyUrl(new URL(url));
				} catch {
					return "web";
				}
			}
			return "doc";
		}
		const byExt = classifyExtension(ext);
		if (byExt !== undefined) return byExt;
		return "doc";
	}
	if (url) {
		try {
			return classifyUrl(new URL(url));
		} catch {
			return "link";
		}
	}
	return "doc";
}

/** An activity type entry as typed (`page`, `mod_page`, `mod/page`); undefined unless it is one of `FETCHED_ACTIVITIES`. */
export function normalizeActivity(input: string): string | undefined {
	const text = input.trim().toLowerCase().replace(/^mod[_/]/, "");
	return FETCHED_ACTIVITIES.includes(text) ? text : undefined;
}

/** Whether `url` is on a whitelisted host (or a subdomain of one); no list allows every host. */
export function hostAllowed(hosts: readonly string[] | undefined, url: URL): boolean {
	if (hosts === undefined) return true;
	const host = url.hostname.toLowerCase();
	return hosts.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

export function activityType(url: URL): string | undefined {
	return /^\/mod\/([a-z0-9_]+)\/view\.php$/.exec(url.pathname)?.[1];
}

/** Whether activities of `type` may be fetched; no list allows every type. */
export function activityAllowed(activities: readonly string[] | undefined, type: string): boolean {
	return activities === undefined || activities.includes(type);
}
