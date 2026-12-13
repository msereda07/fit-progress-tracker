// Brings Obsidian's file index in line with what an import wrote from another process.
//
// Must not import "obsidian": it is unit-tested directly in Node.

/** The part of Obsidian's FileSystemAdapter a sync uses. `update` (re-read one path) is internal; it exists since at least 1.8. */
export interface SyncAdapter {
	list(path: string): Promise<{ files: string[]; folders: string[] }>;
	update?(path: string): Promise<void>;
}

const hidden = (path: string): boolean => path.slice(path.lastIndexOf("/") + 1).startsWith(".");

/**
 * Re-reads every path under the vault folder `root`, so files an import wrote show at once. Obsidian's Linux watcher
 * loses a folder that is removed and created again before it catches up (each link publish makes and drops
 * "Additional sources"); files written into it stayed hidden until "Rebuild vault cache". `known` are the paths the
 * vault lists now: those gone from disk are dropped.
 */
export async function syncVaultFolder(adapter: SyncAdapter, root: string, known: readonly string[]): Promise<void> {
	const update = adapter.update?.bind(adapter);
	if (!update) return;
	const paths = [root];
	let frontier = [root];
	while (frontier.length > 0) {
		const listed = await Promise.all(frontier.map((folder) => adapter.list(folder)));
		const next: string[] = [];
		for (const entry of listed) {
			const subFolders = entry.folders.filter((p) => !hidden(p));
			const files = entry.files.filter((p) => !hidden(p));
			paths.push(...subFolders, ...files);
			next.push(...subFolders);
		}
		frontier = next;
	}
	paths.push(...known.filter((p) => p.startsWith(`${root}/`)));
	// The adapter queues updates in order, so a folder is read before what is inside it.
	await Promise.all([...new Set(paths)].map((p) => update(p)));
}
