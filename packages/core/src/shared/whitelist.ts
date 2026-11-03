// Fetch whitelist of live Moodle imports: which hosts and which Moodle activity types may be fetched beyond the
// course page. Shared by the CLI (`--allow-hosts`, `--allow-activities`), the crawl and the plugin settings.

/** Hosts allowed by default; an entry also covers its subdomains. */
export const DEFAULT_HOSTS: readonly string[] = ["moodle.vut.cz", "fit.vut.cz", "fit.vutbr.cz"];

/** Moodle activity types (`/mod/<type>/view.php`) a live import opens; the default and the only valid entries. */
export const FETCHED_ACTIVITIES: readonly string[] = ["page", "folder", "assign", "url"];

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);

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
