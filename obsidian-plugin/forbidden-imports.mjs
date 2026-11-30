// Build guard: the plugin bundles packages/core from source, and only its storage/engine half. The network and
// import halves (and their dependencies) are spawned through the CLI instead, so they must never be pulled in
// by an import chain. This fails the build if anything resolves into them.

const PACKAGES = ["undici", "ws", "tough-cookie", "cheerio", "parse5", "turndown"];
const BARE = new RegExp(`^(${PACKAGES.join("|")})(/|$)`);
const INSTALLED = new RegExp(`[\\\\/]node_modules[\\\\/](${PACKAGES.join("|")})[\\\\/]`);
const CORE_HALVES = /[\\/]packages[\\/]core[\\/]src[\\/](net|import)([\\\\/]|$)/;

/** Why `path` must not be bundled, or null. */
export function forbiddenReason(path) {
	if (BARE.test(path) || INSTALLED.test(path)) return "a dependency of the network/import half of packages/core";
	if (CORE_HALVES.test(path)) return "packages/core/src/net or packages/core/src/import";
	return null;
}

export const forbiddenImports = {
	name: "forbidden-imports",
	setup(build) {
		build.onResolve({ filter: /.*/ }, async (args) => {
			if (args.pluginData?.forbiddenImportsProbe) return undefined;
			const direct = forbiddenReason(args.path);
			const resolved = direct
				? null
				: await build.resolve(args.path, {
						importer: args.importer,
						namespace: args.namespace,
						resolveDir: args.resolveDir,
						kind: args.kind,
						pluginData: { forbiddenImportsProbe: true },
					});
			const reason = direct ?? (resolved && !resolved.external ? forbiddenReason(resolved.path) : null);
			if (reason === null) return resolved ?? undefined;
			return {
				errors: [
					{
						text: `forbidden import "${args.path}" from ${args.importer || "the entry point"}: ${reason} must not be bundled into the plugin`,
					},
				],
			};
		});
	},
};
