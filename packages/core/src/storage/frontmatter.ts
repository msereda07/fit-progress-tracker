// Line-based splicing of `fpt_*` keys in note frontmatter.

export const PREFIX = "fpt_";

export type Desired = readonly (readonly [string, string])[];

interface Entry {
	key: string | undefined;
	start: number;
	end: number;
}

interface Front {
	nl: string;
	openEnd: number;
	entries: Entry[];
	closeStart: number;
	bodyStart: number;
}

class FrontmatterError extends Error {}

function parseFront(text: string): Front | undefined {
	let nl: string;
	let openEnd: number;
	if (text.startsWith("---\n")) [nl, openEnd] = ["\n", 4];
	else if (text.startsWith("---\r\n")) [nl, openEnd] = ["\r\n", 5];
	else return undefined;
	const found: Entry[] = [];
	let offset = openEnd;
	for (const line of text.slice(openEnd).match(/[^\n]*\n|[^\n]+$/g) ?? []) {
		const start = offset;
		offset += line.length;
		const content = line.replace(/[\n\r]+$/, "");
		if (content === "---" || content === "...") {
			return { nl, openEnd, entries: found, closeStart: start, bodyStart: offset };
		}
		if (content.trim() === "" || content.startsWith("#")) {
			found.push({ key: undefined, start, end: offset });
		} else if (/^[ \t-]/.test(content)) {
			// Indented value or block list item of the previous top-level key.
			const previous = found.at(-1);
			if (previous === undefined) throw new FrontmatterError("not a flat mapping");
			previous.end = offset;
		} else {
			const colon = content.indexOf(":");
			if (colon < 0) throw new FrontmatterError("not a flat mapping");
			const key = content.slice(0, colon);
			const rest = content.slice(colon + 1);
			if (!/^[A-Za-z0-9_.-]+$/.test(key) || !(rest === "" || /^[ \t]/.test(rest))) {
				throw new FrontmatterError("not a flat mapping");
			}
			found.push({ key, start, end: offset });
		}
	}
	throw new FrontmatterError("unterminated frontmatter");
}

/**
 * Rewrites the `fpt_*` keys of `text` to exactly `desired` (in place where present, appended
 * otherwise). Non-`fpt_*` lines and the body are preserved byte for byte.
 */
export function apply(text: string, desired: Desired): string {
	const front = parseFront(text);
	if (front === undefined) {
		if (desired.length === 0) return text;
		return `---\n${desired.map(([k, v]) => `${k}: ${v}\n`).join("")}---\n${text}`;
	}
	let block = "";
	const emitted = new Set<string>();
	let removed = false;
	for (const entry of front.entries) {
		if (entry.key?.startsWith(PREFIX) !== true) {
			block += text.slice(entry.start, entry.end);
			continue;
		}
		const wanted = desired.find(([k]) => k === entry.key);
		if (wanted !== undefined && !emitted.has(wanted[0])) {
			emitted.add(wanted[0]);
			block += `${wanted[0]}: ${wanted[1]}${front.nl}`;
		} else {
			removed = true;
		}
	}
	for (const [key, value] of desired) {
		if (!emitted.has(key)) {
			emitted.add(key);
			block += `${key}: ${value}${front.nl}`;
		}
	}
	if (block === "" && removed) return text.slice(front.bodyStart);
	return text.slice(0, front.openEnd) + block + text.slice(front.closeStart);
}

/** Note bytes without `fpt_*` keys; non-UTF-8 input or malformed frontmatter is returned as is. */
export function strip(bytes: Buffer): Buffer {
	try {
		const stripped = Buffer.from(apply(new TextDecoder("utf-8", { fatal: true }).decode(bytes), []), "utf8");
		return stripped.equals(bytes) ? bytes : stripped;
	} catch {
		return bytes;
	}
}

export function scalar(value: string): string {
	const plain =
		/^[A-Za-z][A-Za-z0-9 _.-]*$/.test(value) &&
		!value.endsWith(" ") &&
		!["true", "false", "null", "yes", "no", "on", "off", "y", "n"].includes(value.toLowerCase());
	return plain ? value : JSON.stringify(value);
}
