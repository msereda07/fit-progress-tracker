// The FIT Nextcloud share: its link and how a subject code finds its folder. Shared by the CLI and the Obsidian plugin.

export const NEXTCLOUD_ORIGIN = "https://nextcloud.fit.vutbr.cz";

/** Folder of lecture recordings, both at the top of the share and below a subject's `Nextcloud/`. */
export const RECORDINGS_DIR = "0_zaznamy";

/**
 * The token of a public link `https://nextcloud.fit.vutbr.cz/s/<token>`; anything after it (`?dir=/iss`) is ignored.
 * Null for every other address. The token opens the share, so treat it as a password.
 */
export function shareToken(link: string): string | null {
	let url: URL;
	try {
		url = new URL(link.trim());
	} catch {
		return null;
	}
	if (url.origin !== NEXTCLOUD_ORIGIN || url.username !== "" || url.password !== "") return null;
	return /^\/s\/([A-Za-z0-9_-]{4,64})(?:\/|$)/.exec(url.pathname)?.[1] ?? null;
}

const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Folders whose name is `code` when case and punctuation are ignored (`KPOZ` finds `kpo-z`). */
export function matchFolders(code: string, names: readonly string[]): string[] {
	const wanted = plain(code);
	return names.filter((name) => plain(name) === wanted);
}
