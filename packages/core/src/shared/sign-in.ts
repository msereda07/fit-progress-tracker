// Third-party sign-in pages. A download redirected to one of them needs the user's own login on that site, which the
// plugin collects in a sign-in tab and hands to the CLI as site cookies (`--session-stdin`). VUT's own SSO
// (id.vut.cz, Moodle, the FIT website) has its separate Moodle connection and is not part of this list.

export const SIGN_IN_HOSTS: readonly string[] = ["accounts.google.com", "login.microsoftonline.com", "login.live.com"];

export function isSignInUrl(url: URL): boolean {
	return SIGN_IN_HOSTS.includes(url.hostname);
}

export function isVutHost(host: string): boolean {
	return host === "vut.cz" || host.endsWith(".vut.cz");
}
