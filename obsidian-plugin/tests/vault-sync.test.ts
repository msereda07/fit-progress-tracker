import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { syncVaultFolder } from "../src/vault-sync";

/** Obsidian's file index over a real folder: `update` re-reads one path, like FileSystemAdapter.update. */
class Index {
	known = new Set<string>();
	constructor(readonly base: string) {}
	async list(dir: string): Promise<{ files: string[]; folders: string[] }> {
		const entries = fs.readdirSync(path.join(this.base, dir), { withFileTypes: true });
		const full = (name: string) => (dir === "" ? name : `${dir}/${name}`);
		return {
			files: entries.filter((e) => e.isFile()).map((e) => full(e.name)),
			folders: entries.filter((e) => e.isDirectory()).map((e) => full(e.name)),
		};
	}
	async update(p: string): Promise<void> {
		if (fs.existsSync(path.join(this.base, p))) this.known.add(p);
		else this.known.delete(p);
	}
}

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function vault(files: string[]): string {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "fpt-vault-sync-"));
	dirs.push(base);
	for (const file of files) {
		fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
		fs.writeFileSync(path.join(base, file), "x");
	}
	return base;
}

describe("syncVaultFolder", () => {
	it("makes the index under the folder match the disk, without hidden files", async () => {
		const base = vault(["2026/IAL/IAL.toml", "2026/IAL/Additional sources/Page/index.md", "2026/IAL/.fit-upstream.bin", "other/note.md"]);
		const index = new Index(base);
		// Obsidian lost the recreated folder's contents and still lists a file the import removed.
		index.known = new Set(["2026", "2026/IAL", "2026/IAL/Additional sources", "2026/IAL/gone.md"]);
		await syncVaultFolder(index, "2026", [...index.known]);
		expect([...index.known].sort()).toEqual([
			"2026",
			"2026/IAL",
			"2026/IAL/Additional sources",
			"2026/IAL/Additional sources/Page",
			"2026/IAL/Additional sources/Page/index.md",
			"2026/IAL/IAL.toml",
		]);
	});

	it("does nothing on an Obsidian without the internal update", async () => {
		const base = vault(["2026/a.md"]);
		await expect(syncVaultFolder({ list: (dir) => new Index(base).list(dir) }, "2026", [])).resolves.toBeUndefined();
	});
});
