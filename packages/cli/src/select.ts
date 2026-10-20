// Interactive selection helpers for `import-moodle --live select` (pure; the live part is a later phase).

import * as nodePath from "node:path";
import { checkCode, rustJoin, safePath, slug } from "@fpt/core/src/storage/workspace";
import { loadSubject, subjectManifests } from "@fpt/core/src/storage/subjects";
import { selectionAscii } from "./args";

/** Asks up to 20 times for a number from 1 to `count`; returns the zero-based index. */
export async function chooseIndex(
	label: string,
	count: number,
	prompt: (label: string) => Promise<string | null>,
	warn: (message: string) => void,
): Promise<number> {
	for (let attempt = 0; attempt < 20; attempt++) {
		const value = await prompt(label);
		if (value === null) throw new Error("selection cancelled");
		if (/^\+?[0-9]+$/.test(value)) {
			const index = Number(value);
			if (index >= 1 && index <= count) return index - 1;
		}
		warn(`Choose a number from 1 to ${count}.`);
	}
	throw new Error("too many invalid selections");
}

/** Existing subject folder for `code`, else `<dir>/<CODE>-<ASCII slug of the course title>`. */
export function selectionDestination(dir: string, code: string, title: string): string {
	checkCode(code);
	const matches: string[] = [];
	for (const path of subjectManifests(dir)) {
		if (loadSubject(path).doc.root.str("code") === code) matches.push(nodePath.dirname(path));
	}
	if (matches.length > 1) throw new Error(`duplicate subject code: ${code}`);
	const [existing] = matches;
	if (existing !== undefined) return existing;
	let name: string;
	try {
		name = slug(selectionAscii(title));
	} catch {
		name = code;
	}
	const path = rustJoin(dir, `${code}-${name}`);
	safePath(path);
	return path;
}
