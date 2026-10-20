import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";

export const SEM = "2026-2027/winter";

const roots: string[] = [];

/** A fresh temp directory removed after the current test. */
export function makeRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "fpt-engine-"));
	roots.push(root);
	return root;
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export function put(root: string, relative: string, content: string): string {
	const full = join(root, relative);
	mkdirSync(dirname(full), { recursive: true });
	writeFileSync(full, content);
	return full;
}

export function read(root: string, relative: string): string {
	return readFileSync(join(root, relative), "utf8");
}

/** Relative path -> content of every file below `dir`. */
export function snapshot(dir: string, base = dir, found: Record<string, string> = {}): Record<string, string> {
	for (const name of readdirSync(dir).sort()) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) snapshot(path, base, found);
		else found[path.slice(base.length + 1)] = readFileSync(path, "utf8");
	}
	return found;
}
