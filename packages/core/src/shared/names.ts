// Pure file/page naming, synthetic-ID stripping, and optional "clean names on fetch" helpers.
// Lives under packages/core/src/shared so both packages/core (CLI) and obsidian-plugin can use it.

import { decodeSegment, parseUrl, pathOf } from "./url";

const SCRIPT_EXTENSIONS = new Set(["php", "asp", "aspx", "jsp", "cgi", "shtml", "xhtml", "html", "htm", "do", "action"]);
const GENERIC_ENDPOINTS = new Set(["pluginfile", "download", "view", "index", "getfile", "file", "attachment"]);

const SYNTHETIC_ID_SUFFIX = /\s*\((?:crawl|web|extra|moodle)-(?:file|page|cm)-\d+(?:-\d+)?\)$/i;
const SYNTHETIC_ID_ONLY = /^(?:crawl|web|extra|moodle)-(?:file|page|cm)-\d+(?:-\d+)?$/i;

const GENERIC_LINK_LABELS = new Set([
	"pdf", "doc", "docx", "ppt", "pptx", "odt", "odp", "xls", "xlsx", "csv", "txt", "rtf",
	"zip", "tar", "gz", "tgz", "rar", "7z", "mp4", "webm", "mkv", "png", "jpg", "jpeg", "svg", "gif",
	"file", "files", "soubor", "soubory", "download", "stáhnout", "stahnout", "link", "odkaz",
	"open", "otevřít", "otevrit", "view", "zobrazit", "here", "zde", "slides", "slajdy", "prezentace",
	"video", "image", "img", "obrázek", "obrazek", "archive", "archiv", "attachment", "příloha", "priloha",
	"source", "code", "kód", "kod",
]);

/** Returns the final path segment (filename) of a relative or absolute path, or null when empty. */
export function fileBaseName(filePath: string | null | undefined): string | null {
	if (!filePath) return null;
	const parts = filePath.split(/[\\/]/).filter((p) => p !== "" && p !== "." && p !== "..");
	return parts.at(-1) ?? null;
}

/** Splits a filename into `[stem, extWithDot]` (e.g. `"01_intro.pdf"` -> `["01_intro", ".pdf"]`). */
export function splitFileStemExt(fileName: string): [string, string] {
	const dot = fileName.lastIndexOf(".");
	if (dot <= 0 || dot === fileName.length - 1) return [fileName, ""];
	return [fileName.slice(0, dot), fileName.slice(dot)];
}

/** Extracts a decoded filename from the last path segment of a URL, if valid. */
export function urlFileName(rawUrl: string | null | undefined): string | null {
	if (!rawUrl) return null;
	const u = parseUrl(rawUrl);
	if (!u || !u.pathname.startsWith("/")) return null;
	const path = pathOf(u);
	const raw = path.slice(path.lastIndexOf("/") + 1);
	if (!raw) return null;
	const decoded = decodeSegment(raw);
	if (!decoded || decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) return null;
	if (/[\u0000-\u001f\u007f-\u009f]/.test(decoded)) return null;
	return decoded;
}

/** True for server-script URL segments (`view.php`, `download`, `pluginfile.php`) that are not real file names. */
export function isScriptFileName(fileName: string): boolean {
	const base = fileBaseName(fileName);
	if (!base) return true;
	const [stem, ext] = splitFileStemExt(base);
	if (ext !== "") {
		return SCRIPT_EXTENSIONS.has(ext.slice(1).toLowerCase());
	}
	return GENERIC_ENDPOINTS.has(stem.toLowerCase());
}

/** True when a title ends with (or is) a synthetic manifest ID such as `pdf (crawl-file-2)`. */
export function hasSyntheticIdSuffix(title: string): boolean {
	const trimmed = title.trim();
	return SYNTHETIC_ID_ONLY.test(trimmed) || SYNTHETIC_ID_SUFFIX.test(trimmed);
}

/** Strips a synthetic collision suffix (`(crawl-file-2)`, `(web-page-3)`, etc.) from a title. */
export function stripSyntheticIdSuffix(title: string): string {
	const trimmed = title.trim();
	if (SYNTHETIC_ID_ONLY.test(trimmed)) return "";
	return trimmed.replace(SYNTHETIC_ID_SUFFIX, "").trim();
}

/** True for uninformative anchor labels like `"pdf"`, `"download"`, `"Soubor"`, raw URLs, or synthetic IDs. */
export function isGenericLinkLabel(label: string | null | undefined): boolean {
	if (!label) return true;
	const stripped = stripSyntheticIdSuffix(label);
	if (stripped === "") return true;
	if (/^https?:\/\//i.test(stripped)) return true;
	const normalized = stripped
		.toLowerCase()
		.replace(/^[\s[\]()•·\-–—:]+|[\s[\]()•·\-–—:]+$/g, "");
	return normalized === "" || GENERIC_LINK_LABELS.has(normalized);
}

/** Decodes valid UTF-8 percent-escape runs (`%20`, `%C3%A1`) without corrupting stray `%` characters. */
export function decodePercentSafe(raw: string): string {
	return raw.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
		try {
			return decodeURIComponent(seq);
		} catch {
			return seq;
		}
	});
}

/**
 * Produces a clean human-readable title from a raw filename or page/section title:
 * - Decodes percent-escapes (`%20`, UTF-8 bytes)
 * - Strips synthetic IDs (`(crawl-file-2)`) and Moodle/VUT boilerplate (`Kurz: ... | E-LEARNING VUT`)
 * - For files: drops the extension, converts underscores, dot-separators (preserving version numbers like `v1.2`),
 *   and slug hyphens into readable spaces
 */
export function cleanDisplayName(raw: string, options: { isFile?: boolean } = {}): string {
	const fallback = raw.trim();
	if (fallback === "") return "";

	let text = decodePercentSafe(stripSyntheticIdSuffix(fallback) || fallback);

	if (options.isFile) {
		const [stem] = splitFileStemExt(text);
		if (stem.trim() !== "") text = stem;
	} else {
		text = text.replace(/^(?:Kurz|Course)\s*:\s*/i, "");
		for (let i = 0; i < 2; i++) {
			text = text.replace(/\s*[|–—-]\s*(?:E-LEARNING\s+VUT|Moodle\s+VUT|FIT\s+VUT|VUT\s+Brno|VUT)\s*$/i, "");
		}
	}

	// Underscores -> spaces; repeated dashes -> spaced dash.
	text = text.replace(/_+/g, " ");
	text = text.replace(/\s*--+\s*/g, " - ");

	if (options.isFile) {
		// Dot separators in filenames (`01.Intro.to.Graphs` -> `01 Intro to Graphs`), keeping `1.2` / `v2.1`.
		text = text.replace(/(?<=[A-Za-zÀ-ž0-9])\.(?=[A-Za-zÀ-ž])/g, " ");
		text = text.replace(/(?<=[A-Za-zÀ-ž])\.(?=[0-9])/g, " ");
		// Pure hyphen-slug filenames with 2+ hyphens and no spaces (`01-intro-to-trees` -> `01 intro to trees`).
		if (!text.includes(" ") && (text.match(/-/g)?.length ?? 0) >= 2) {
			text = text.replace(/-/g, " ");
		}
	}

	text = text.replace(/\s+/g, " ").replace(/^[\s\-_|:,;]+|[\s\-_|:,;]+$/g, "");
	return text === "" ? fallback : text;
}

/** Cleans a filename for saving on disk while keeping its original extension intact. */
export function cleanFileNameForDisk(rawFileName: string): string {
	const decoded = decodePercentSafe(rawFileName.trim());
	const [stem, ext] = splitFileStemExt(decoded);
	const cleanedStem = cleanDisplayName(decoded, { isFile: true });
	if (cleanedStem === "") return decoded;
	return ext !== "" && stem !== "" ? `${cleanedStem}${ext}` : cleanedStem;
}

/**
 * Picks the best real filename for a fetched file (preferring `Content-Disposition` filename, then final URL
 * basename, then original URL basename — skipping server scripts like `view.php`).
 */
export function realFileNameOf(filename: string | null, finalUrl: string, origUrl: string): string | null {
	for (const candidate of [filename, urlFileName(finalUrl), urlFileName(origUrl)]) {
		if (!candidate) continue;
		const base = fileBaseName(candidate);
		if (base && !isScriptFileName(base)) return base;
	}
	return null;
}

/** Resolves the title for a crawled file item or file link: uses the file's real name (optionally cleaned). */
export function resolveFileTitle(options: {
	filename: string | null;
	finalUrl: string;
	url: string;
	anchorLabel: string | null;
	cleanNames: boolean;
}): string {
	const realName = realFileNameOf(options.filename, options.finalUrl, options.url);
	if (realName !== null) {
		return options.cleanNames ? cleanDisplayName(realName, { isFile: true }) : decodePercentSafe(realName);
	}
	const fallback = (options.anchorLabel ?? "").trim() || "file";
	return options.cleanNames ? cleanDisplayName(fallback, { isFile: false }) : fallback;
}

/**
 * Human-readable display title for a manifest item in the Study Graph and Inspector:
 * - File items (`kind === "file"`) use their actual file name (or clean stem when already matching the file stem),
 *   fixing legacy manifests whose titles contained `"pdf (crawl-file-2)"` or generic link text.
 * - Any item whose stored title carries a synthetic `(crawl-file-N)` / `(crawl-page-N)` suffix falls back to its
 *   filename stem or stripped title.
 */
export function itemDisplayTitle(item: {
	kind?: string | null;
	title: string;
	path?: string | null;
	source_url?: string | null;
}): string {
	const rawTitle = item.title.trim();
	const base = fileBaseName(item.path);

	if (item.kind === "file") {
		if (base) {
			const [stem] = splitFileStemExt(base);
			if (
				rawTitle !== "" &&
				!hasSyntheticIdSuffix(rawTitle) &&
				(rawTitle.toLowerCase() === base.toLowerCase() || rawTitle.toLowerCase() === stem.toLowerCase())
			) {
				return rawTitle;
			}
			return base;
		}
		const fromUrl = urlFileName(item.source_url);
		if (fromUrl && !isScriptFileName(fromUrl)) return decodePercentSafe(fromUrl);
		return stripSyntheticIdSuffix(rawTitle) || rawTitle;
	}

	if (hasSyntheticIdSuffix(rawTitle)) {
		if (base) {
			const [stem] = splitFileStemExt(base);
			if (stem) return stem;
		}
		return stripSyntheticIdSuffix(rawTitle) || rawTitle;
	}

	return rawTitle;
}

/**
 * Human-readable display title for an unfetched/gray `[[links]]` entry in the Study Graph and Inspector:
 * replaces generic labels (`"pdf"`, `"download"`, `"Soubor"`) or synthetic IDs with the URL's real filename.
 */
export function linkDisplayTitle(link: { title: string; url: string; type?: string | null }): string {
	const rawTitle = link.title.trim();
	const fromUrl = urlFileName(link.url);
	const hasRealFile = fromUrl !== null && !isScriptFileName(fromUrl);

	if (link.type !== "web" && hasRealFile && (isGenericLinkLabel(rawTitle) || hasSyntheticIdSuffix(rawTitle))) {
		return decodePercentSafe(fromUrl);
	}
	if (hasSyntheticIdSuffix(rawTitle)) {
		return stripSyntheticIdSuffix(rawTitle) || (hasRealFile ? decodePercentSafe(fromUrl) : link.url);
	}
	return rawTitle || (hasRealFile ? decodePercentSafe(fromUrl) : link.url);
}
