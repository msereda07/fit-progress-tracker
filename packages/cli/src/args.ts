// Port of the argument grammar in src/cli.rs. Error texts are part of the --json contract:
// `errorCode` classifies failures by message, so every string here must match Rust exactly.

import { type FetchType, normalizeActivity, normalizeHost, normalizeType, normalizeUrlRule } from "@fpt/core/src/shared/whitelist";

export type Options = ReadonlyMap<string, string>;

export interface Globals {
	root: string | undefined;
	json: boolean;
	events: boolean;
	sessionStdin: boolean;
	args: string[];
}

const SESSION_COMMANDS = new Set([
	"session-check",
	"moodle-courses",
	"check-moodle",
	"import-moodle",
	"import-links",
	"crawl",
	"import-node",
	"scan-node",
	"probe-start-page",
	"nextcloud-check",
	"nextcloud-list",
	"nextcloud-sync",
]);

export function parseGlobals(argv: readonly string[]): { globals: Globals; error?: string } {
	const args = [...argv];
	const globals: Globals = { root: undefined, json: false, events: false, sessionStdin: false, args };
	const fail = (error: string) => ({ globals, error });
	for (;;) {
		const first = args[0];
		if (first === "--root" && globals.root === undefined) {
			if (args.length < 2) return fail("--root requires a path");
			globals.root = args[1];
			args.splice(0, 2);
		} else if (first === "--json" && !globals.json) {
			globals.json = true;
			args.shift();
		} else if (first === "--events" && !globals.events) {
			globals.events = true;
			args.shift();
		} else if (first === "--session-stdin" && !globals.sessionStdin) {
			globals.sessionStdin = true;
			args.shift();
		} else {
			break;
		}
	}
	if (globals.events && !globals.json) return fail("--events requires --json");
	if (globals.sessionStdin && !globals.json) return fail("--session-stdin requires --json");
	if (globals.sessionStdin && !SESSION_COMMANDS.has(args[0] ?? "")) {
		return fail(
			"--session-stdin supports only session-check, moodle-courses, check-moodle, import-moodle --url, import-links, crawl, import-node, scan-node, nextcloud-check, nextcloud-list and nextcloud-sync",
		);
	}
	return { globals };
}

export function jsonCommandError(args: readonly string[]): string | undefined {
	const first = args[0];
	const interactive =
		first === undefined ||
		first === "help" ||
		first === "--help" ||
		(first === "import-moodle" && args.includes("--live")) ||
		args[1] === "--help";
	return interactive ? "--json requires a one-shot command; the shell, help and --live select are interactive" : undefined;
}

export function isHelp(args: readonly string[]): boolean {
	const command = args[0] ?? "--help";
	return command === "help" || command === "--help" || args[1] === "--help";
}

export function flags(args: readonly string[]): Map<string, string> {
	const options = new Map<string, string>();
	const whole = args.length - (args.length % 2);
	for (let i = 0; i < whole; i += 2) {
		const key = args[i] as string;
		if (!key.startsWith("--") || options.has(key)) throw new Error("invalid or repeated option");
		options.set(key, args[i + 1] as string);
	}
	if (whole !== args.length) throw new Error("option requires a value");
	return options;
}

export function allowed(options: Options, names: readonly string[]): void {
	for (const key of options.keys()) {
		if (!names.includes(key)) throw new Error("unknown option");
	}
}

/** Expands one bare boolean switch (like `--clean-names`) to `flag "true"` when followed by another flag or end of args. */
export function expandSwitch(args: readonly string[], flag: string): string[] {
	const expanded = [args[0] as string];
	let i = 1;
	while (i < args.length) {
		const arg = args[i] as string;
		expanded.push(arg);
		const next = args[i + 1];
		if (arg === flag && (next === undefined || next.startsWith("--"))) {
			expanded.push("true");
			i += 1;
		} else {
			if (next !== undefined) expanded.push(next);
			i += 2;
		}
	}
	return expanded;
}

export function expandSwitches(args: readonly string[]): string[] {
	return expandSwitch(args, "--apply");
}

const WS = "\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const RUST_WHITESPACE = new RegExp(`^[${WS}]$`, "u");
const RUST_TRIM = new RegExp(`^[${WS}]+|[${WS}]+$`, "gu");

export function rustTrim(text: string): string {
	return text.replace(RUST_TRIM, "");
}

export function shellWords(line: string): string[] {
	const words: string[] = [];
	let word = "";
	let quoted = false;
	let started = false;
	const chars = [...line];
	for (let i = 0; i < chars.length; i++) {
		const ch = chars[i] as string;
		if (ch === "\\" && quoted && chars[i + 1] === '"') {
			word += '"';
			i += 1;
		} else if (ch === '"') {
			quoted = !quoted;
			started = true;
		} else if (RUST_WHITESPACE.test(ch) && !quoted) {
			if (started) {
				words.push(word);
				word = "";
				started = false;
			}
		} else {
			word += ch;
			started = true;
		}
	}
	if (quoted) throw new Error("unterminated double quote");
	if (started) words.push(word);
	return words;
}

const U32_MAX = 0xffff_ffffn;
const U64_MAX = 0xffff_ffff_ffff_ffffn;
const ISIZE_MAX = 0x7fff_ffff_ffff_ffffn;
const MIB = 1024n * 1024n;

function nonnegative(input: string, label: string): bigint {
	if (input === "" || !/^[0-9]+$/.test(input)) throw new Error(`${label} must be a nonnegative integer`);
	const value = BigInt(input);
	if (value > U64_MAX) throw new Error(`${label} is too large`);
	return value;
}

export interface Limits {
	depth: number;
	maxFileBytes: bigint;
	hosts?: readonly string[];
	activities?: readonly string[];
	allowUrls?: readonly string[];
	allowTypes?: readonly FetchType[];
	cleanNames?: boolean;
}

function parseBoolOption(options: Options, name: string): boolean | undefined {
	const raw = options.get(name);
	if (raw === undefined) return undefined;
	const lower = raw.trim().toLowerCase();
	if (lower === "true" || lower === "1" || lower === "yes") return true;
	if (lower === "false" || lower === "0" || lower === "no") return false;
	throw new Error(`${name} must be true or false`);
}

export function liveLimits(options: Options): Limits {
	const depth = nonnegative(options.get("--depth") ?? "1", "--depth");
	if (depth > U32_MAX) throw new Error("--depth is too large");
	const mib = nonnegative(options.get("--max-file-mib") ?? "512", "--max-file-mib");
	const bytes = mib * MIB;
	if (bytes > U64_MAX || bytes === 0n || bytes > ISIZE_MAX) throw new Error("options: invalid-file-limit");
	const limits: Limits = { depth: Number(depth), maxFileBytes: bytes };
	const hosts = whitelist(options, "--allow-hosts", normalizeHost, "host");
	if (hosts !== undefined) limits.hosts = hosts;
	const activities = whitelist(options, "--allow-activities", normalizeActivity, "activity type");
	if (activities !== undefined) limits.activities = activities;
	const allowUrls = whitelist(options, "--allow-urls", normalizeUrlRule, "URL rule");
	if (allowUrls !== undefined) limits.allowUrls = allowUrls;
	const allowTypes = whitelist(options, "--allow-types", normalizeType, "content type");
	if (allowTypes !== undefined) limits.allowTypes = allowTypes as FetchType[];
	const cleanNames = parseBoolOption(options, "--clean-names");
	if (cleanNames !== undefined) limits.cleanNames = cleanNames;
	return limits;
}

/** A comma-separated `--allow-*` list; absent means no restriction, "" allows nothing. */
function whitelist(options: Options, name: string, normalize: (entry: string) => string | undefined, label: string): string[] | undefined {
	const raw = options.get(name);
	if (raw === undefined) return undefined;
	const out: string[] = [];
	for (const entry of raw.split(",")) {
		if (entry.trim() === "") continue;
		const value = normalize(entry);
		if (value === undefined) throw new Error(`${name}: invalid ${label} ${entry.trim()}`);
		if (!out.includes(value)) out.push(value);
	}
	return out;
}

const CZECH: Readonly<Record<string, string>> = {
	á: "a", ä: "a", Á: "A", Ä: "A", č: "c", Č: "C", ď: "d", Ď: "D",
	é: "e", ě: "e", É: "E", Ě: "E", í: "i", Í: "I", ň: "n", Ň: "N",
	ó: "o", ö: "o", Ó: "O", Ö: "O", ř: "r", Ř: "R", š: "s", Š: "S",
	ť: "t", Ť: "T", ú: "u", ů: "u", ü: "u", Ú: "U", Ů: "U", Ü: "U",
	ý: "y", Ý: "Y", ž: "z", Ž: "Z",
};

/** Title part of `selection_destination` before `workspace::slug`: drops a trailing `(…)` and transliterates Czech letters. */
export function selectionAscii(title: string): string {
	const open = title.lastIndexOf("(");
	const base = title.endsWith(")") && open >= 0 ? rustTrim(title.slice(0, open)) : title;
	let ascii = "";
	for (const c of base) {
		if (ascii.length >= 120) break;
		ascii += CZECH[c] ?? (/^[A-Za-z0-9]$/.test(c) ? c : "-");
	}
	return ascii;
}
