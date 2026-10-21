import { defineConfig } from "vitest/config";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export default defineConfig({
	resolve: {
		alias: {
			obsidian: fileURLToPath(new URL("./tests/obsidian-host.ts", import.meta.url)),
			// packages/core is imported from source; its smol-toml must resolve from this package too.
			"smol-toml": createRequire(import.meta.url).resolve("smol-toml"),
		},
	},
	test: { include: ["tests/*.test.ts"] },
});
