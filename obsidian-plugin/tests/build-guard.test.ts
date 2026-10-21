// The bundle must never pull in the network/import half of packages/core or its dependencies.
import { build } from "esbuild";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import { forbiddenImports } from "../forbidden-imports.mjs";

const CORE = resolve(__dirname, "../../packages/core/src");

async function bundle(contents: string): Promise<{ errors: string[] }> {
	try {
		await build({
			stdin: { contents, resolveDir: __dirname, loader: "ts" },
			bundle: true,
			write: false,
			logLevel: "silent",
			platform: "node",
			external: ["node:*"],
			plugins: [forbiddenImports],
		});
		return { errors: [] };
	} catch (error) {
		return { errors: ((error as { errors?: { text: string }[] }).errors ?? []).map((e) => e.text) };
	}
}

describe("esbuild forbidden-imports guard", () => {
	it.each(["undici", "ws", "tough-cookie", "cheerio", "parse5", "turndown"])("rejects %s", async (name) => {
		const { errors } = await bundle(`import "${name}";`);
		expect(errors.some((text) => text.includes(`forbidden import "${name}"`))).toBe(true);
	});

	it.each(["net/http.ts", "import/moodle.ts"])("rejects packages/core/src/%s", async (file) => {
		const { errors } = await bundle(`import "${resolve(CORE, file)}";`);
		expect(errors.some((text) => text.includes("forbidden import"))).toBe(true);
	});

	it("rejects an import that reaches them through a re-export", async () => {
		const { errors } = await bundle(`export * from "${resolve(CORE, "net/index.ts")}";`);
		expect(errors.some((text) => text.includes("forbidden import"))).toBe(true);
	});

	it("accepts the storage/engine half and plain dependencies", async () => {
		const { errors } = await bundle(`import "${resolve(CORE, "engine.ts")}"; import "smol-toml"; import "node:fs";`);
		expect(errors).toEqual([]);
	});
});
