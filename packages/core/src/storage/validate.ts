// Port of the artifact half of Rust `storage::import::validate_metadata`: identity, ownership, URL, status
// and cross-reference checks on `[[artifacts]]` with byte-exact error messages.

import type { Table, TomlDocument } from "../toml/document";
import { relativeFile } from "./discovery";
import { entries, field } from "./manifest";

const SECRET_KEYS = new Set([
	"sesskey",
	"token",
	"wstoken",
	"access_token",
	"client_secret",
	"client_token",
	"password",
	"signature",
	"sig",
]);

const COMPARISON_REASONS = new Set([
	"missing-history",
	"corrupt-history",
	"unsupported-format",
	"foreign-evidence",
	"legacy-ambiguous-authorship",
	"legacy-lost-attributes",
	"unsupported-syntax",
	"incomplete-content",
	"resource-limit",
]);

const ASCII_UPPER = /[A-Z]/g;

/** `import::moodle::clean_url`: an http(s) URL without credentials or secret query keys, else undefined. */
export function cleanUrl(base: string, href: string): string | undefined {
	if (/\p{Cc}/u.test(href)) return undefined;
	let url: URL;
	try {
		url = new URL(href, base);
	} catch {
		return undefined;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
	if (url.username !== "" || url.password !== "") return undefined;
	for (const key of url.searchParams.keys()) {
		if (SECRET_KEYS.has(key.replace(ASCII_UPPER, (c) => c.toLowerCase()))) return undefined;
	}
	return url.href;
}

/** `import::moodle::url_key`: the canonical identity of a source URL. */
export function urlKey(input: string): string {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		return input;
	}
	url.hash = "";
	const path = url.pathname;
	if (path === "/course/view.php" || path === "/course/section.php" || (path.startsWith("/mod/") && path.endsWith("/view.php"))) {
		const id = [...url.searchParams].find(([k, v]) => k === "id" && /^[0-9]+$/.test(v))?.[1];
		if (id !== undefined) {
			url.search = "";
			url.searchParams.append("id", id);
			return url.href;
		}
	}
	const pairs = [...url.searchParams].filter(
		([k]) => !(path.includes("pluginfile.php") && (k === "forcedownload" || k === "time")),
	);
	url.search = "";
	if (pairs.length > 0) url.search = new URLSearchParams(pairs).toString();
	return url.href;
}

function validReason(reason: string): boolean {
	return COMPARISON_REASONS.has(reason);
}

function validateSemanticMetadata(subject: string, v: Table): void {
	for (const key of ["semantic_kind", "semantic_format", "semantic_baseline", "content_authority", "content_reason"]) {
		if (v.has(key) && v.str(key) === undefined) throw new Error(`invalid ${key}`);
	}
	const kind = v.str("semantic_kind");
	if (kind !== undefined && !["root", "activity", "binary"].includes(kind)) throw new Error("invalid semantic kind");
	const baseline = v.str("semantic_baseline");
	if (baseline !== undefined) relativeFile(subject, baseline);
	if (v.has("semantic_format") && (!v.has("semantic_kind") || !v.has("semantic_baseline"))) {
		throw new Error("incomplete semantic reference");
	}
	if (v.has("semantic_baseline") && (!v.has("semantic_format") || !v.has("semantic_kind"))) {
		throw new Error("incomplete semantic reference");
	}
	const authority = v.str("content_authority");
	if (authority !== undefined) {
		if (!["complete", "unverified"].includes(authority) || (authority === "unverified" && v.str("content_reason") === undefined)) {
			throw new Error("invalid content authority");
		}
	} else if (v.has("content_reason")) {
		throw new Error("content reason without authority");
	}
}

function validateReviews(subject: string, t: Table): void {
	const versions = t.aot("versions");
	if (versions === undefined) throw new Error("reviews without versions");
	const reviews = t.aot("reviews");
	if (reviews === undefined) throw new Error("invalid reviews");
	for (const [index, r] of reviews.entries()) {
		if (
			r.str("id") !== `review-${index + 1}` ||
			!["update", "conflict"].includes(r.str("kind") ?? "") ||
			!["pending", "acknowledged"].includes(r.str("state") ?? "")
		) {
			throw new Error("invalid review metadata");
		}
		const reference = (key: string): number => {
			const n = r.value(key);
			if (typeof n !== "bigint" || n <= BigInt(0) || n > BigInt(versions.length)) throw new Error(`invalid ${key}`);
			return Number(n);
		};
		const previous = reference("previous_version");
		const published = reference("published_version");
		if (previous >= published) throw new Error("invalid review version order");
		const old = versions[previous - 1] as Table;
		const incoming = versions[published - 1] as Table;
		const bound: [string, Table, string][] = [
			["local_path", old, "path"],
			["incoming_path", incoming, "path"],
			["previous_source_baseline", old, "source_baseline"],
			["previous_rendered_baseline", old, "rendered_baseline"],
		];
		for (const [key, row, name] of bound) {
			const p = field(r, key);
			relativeFile(subject, p);
			if (row.str(name) !== p) throw new Error("review reference differs from bound version");
		}
		field(r, "reason");
		for (const [key, row] of [
			["previous_semantic_baseline", old],
			["new_semantic_baseline", incoming],
		] as const) {
			if (!r.has(key)) continue;
			const p = r.str(key);
			if (p === undefined) throw new Error("invalid review semantic path");
			relativeFile(subject, p);
			if (row.str("semantic_baseline") !== p) throw new Error("foreign review semantic reference");
		}
	}
}

/** Everything `validate_metadata` checks about `[[artifacts]]`; a manifest without them passes. */
export function validateArtifacts(subject: string, doc: TomlDocument): void {
	if (!doc.root.has("artifacts")) return;
	const moodle = doc.data.moodle;
	const source = typeof moodle === "object" && moodle !== null && !Array.isArray(moodle) ? (moodle as Record<string, unknown>).source_id : undefined;
	const course = typeof source === "string" ? source : undefined;
	// Public web sources and user-picked links own their artifacts through their `web:` / `extra:` identity.
	const web = entries(doc, "sections")
		.map((t) => t.str("source_id"))
		.filter((s): s is string => s !== undefined && (s.startsWith("web:") || s.startsWith("extra:")));
	// Picked links are owned by `extra:<CODE>` even when they sit in a course section.
	const code = doc.root.str("code");
	const picked = code === undefined ? undefined : `extra:${code}`;
	if (course === undefined && web.length === 0 && picked === undefined) {
		throw new Error("artifacts require an imported course or web source identity");
	}
	const artifacts = doc.root.aot("artifacts");
	if (artifacts === undefined) throw new Error("invalid artifacts collection");
	const ids = new Set<string>();
	const urls = new Map<string, string>();
	const claim = (owner: string, url: string, id: string): boolean => {
		const key = JSON.stringify([owner, urlKey(url)]);
		const old = urls.get(key);
		urls.set(key, id);
		return old !== undefined && old !== id;
	};
	const workItems = entries(doc, "items");
	for (const t of artifacts) {
		const id = field(t, "id");
		if (!/^[A-Za-z0-9-]+$/.test(id) || ids.has(id)) throw new Error("invalid or duplicate artifact ID");
		ids.add(id);
		const owner = field(t, "owner_source_id");
		const moodleOwned = course !== undefined && (owner === course || owner.startsWith(`${course}:cm:`));
		const owns = (prefix: string): boolean => owner === prefix || owner.startsWith(`${prefix}::`);
		const webOwned = web.some(owns) || (picked !== undefined && owns(picked));
		if (!moodleOwned && !webOwned) throw new Error("foreign artifact owner");
		const url = field(t, "source_url");
		if (cleanUrl(url, url) !== url) throw new Error("invalid artifact source URL");
		if (claim(owner, url, id)) throw new Error("duplicate artifact source URL");
		const status = t.str("status");
		if (status === undefined || !["local", "generated", "unavailable", "ambiguous", "failed", "login-required"].includes(status)) {
			throw new Error("invalid artifact status");
		}
		const work = t.str("work_item_id");
		if (work !== undefined && !workItems.some((w) => w.str("id") === work)) throw new Error("unknown artifact work reference");
		const path = t.str("path");
		if (path !== undefined) relativeFile(subject, path);
		if (t.has("source_urls")) {
			const aliases = t.value("source_urls");
			if (!Array.isArray(aliases)) throw new Error("invalid source URLs");
			for (const alias of aliases) {
				if (typeof alias !== "string") throw new Error("invalid source URL");
				if (cleanUrl(alias, alias) !== alias) throw new Error("unsafe source alias");
				if (claim(owner, alias, id)) throw new Error("duplicate artifact source alias");
			}
		}
		if (t.has("versions")) {
			const versions = t.aot("versions");
			if (versions === undefined) throw new Error("invalid artifact versions");
			for (const v of versions) {
				for (const key of ["path", "source_baseline", "rendered_baseline"]) relativeFile(subject, field(v, key));
				validateSemanticMetadata(subject, v);
			}
		}
		for (const key of ["path", "work_item_id", "diagnostic", "comparison_status", "comparison_reason"]) {
			if (t.has(key) && t.str(key) === undefined) throw new Error(`invalid artifact ${key}`);
		}
		const comparison = t.str("comparison_status");
		if (comparison !== undefined) {
			if (comparison !== "unverified" || !validReason(field(t, "comparison_reason"))) throw new Error("invalid comparison metadata");
		} else if (t.has("comparison_reason")) {
			throw new Error("comparison reason without status");
		}
		if (t.has("candidates")) {
			const candidates = t.aot("candidates");
			if (candidates === undefined) throw new Error("invalid artifact candidates");
			for (const [index, c] of candidates.entries()) {
				if (c.str("id") !== `candidate-${index + 1}`) throw new Error("invalid candidate sequence");
				for (const key of ["path", "source_baseline", "rendered_baseline"]) relativeFile(subject, field(c, key));
				if (!validReason(field(c, "reason"))) throw new Error("invalid candidate reason");
				validateSemanticMetadata(subject, c);
			}
		}
		if (t.has("reviews")) validateReviews(subject, t);
	}
}
