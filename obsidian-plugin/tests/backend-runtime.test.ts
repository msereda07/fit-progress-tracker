// How the Backend starts the CLI: the bundled script runs on process.execPath with ELECTRON_RUN_AS_NODE=1, then on
// `node`, and an explicit binary overrides both. The runtimes here are shell stubs that report how they were started.
import { chmod, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Backend } from "../src/backend";
import type { ImportEvent } from "../src/contract";
import { CONTRACT_VERSION } from "../src/contract";

interface Started {
	args: string;
	run_as_node: string;
}

let dir: string;
let log: string;
let savedRunAsNode: string | undefined;

async function stub(name: string, body: string): Promise<string> {
	const path = join(dir, name);
	await writeFile(path, `#!/bin/sh\n${body}\n`);
	await chmod(path, 0o755);
	return path;
}

/** A runtime that records its name in the log and answers with the arguments and ELECTRON_RUN_AS_NODE it saw. */
function answering(name: string, extra = ""): Promise<string> {
	return stub(
		name,
		`echo ${name} >> "${log}"\n${extra}printf '{"v":${CONTRACT_VERSION},"ok":true,"command":"list-semesters","result":{"args":"%s","run_as_node":"%s"},"warnings":[]}\\n' "$*" "$ELECTRON_RUN_AS_NODE"`,
	);
}

/** A runtime that starts but ignores the script and prints nothing, like an Electron without the runAsNode fuse. */
function silent(name: string): Promise<string> {
	return stub(name, `echo ${name} >> "${log}"\nexit 0`);
}

async function started(path: string): Promise<string[]> {
	return (await readFile(path, "utf8")).split("\n").filter((line) => line !== "");
}

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "fit-tracker-runtime-"));
});

afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
	savedRunAsNode = process.env.ELECTRON_RUN_AS_NODE;
	delete process.env.ELECTRON_RUN_AS_NODE;
	log = join(dir, `log-${Math.random().toString(36).slice(2)}`);
	await writeFile(log, "");
});

afterEach(() => {
	if (savedRunAsNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
	else process.env.ELECTRON_RUN_AS_NODE = savedRunAsNode;
});

describe("bundled CLI runtime", () => {
	it("runs the script on process.execPath with ELECTRON_RUN_AS_NODE=1 by default", async () => {
		const script = join(dir, "report.mjs");
		await writeFile(
			script,
			`process.stdout.write(JSON.stringify({ v: ${CONTRACT_VERSION}, ok: true, command: "list-semesters", ` +
				`result: { execPath: process.execPath, run_as_node: process.env.ELECTRON_RUN_AS_NODE, argv: process.argv.slice(2) }, warnings: [] }) + "\\n");\n`,
		);
		const backend = new Backend({ script, root: dir, prefixArgs: ["--prefix"] });
		const result = await backend.run<{ execPath: string; run_as_node: string; argv: string[] }>("list-semesters");
		expect(result.execPath).toBe(process.execPath);
		expect(result.run_as_node).toBe("1");
		expect(result.argv).toEqual(["--prefix", "--root", dir, "--json", "list-semesters"]);
		// The flag is given to the child only, never set on the plugin's own process.
		expect(process.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
	});

	it("starts the configured runtime first, with the script as its first argument", async () => {
		const electron = await answering("electron");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: "node", root: dir });
		const result = await backend.run<Started>("list-semesters");
		expect(result.run_as_node).toBe("1");
		expect(result.args).toBe(`/plugin/fpt-cli.mjs --root ${dir} --json list-semesters`);
		expect(await started(log)).toEqual(["electron"]);
	});

	it("falls back to node when the runtime cannot be spawned", async () => {
		const node = await answering("node");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: join(dir, "missing-electron"), nodeCommand: node, root: dir });
		const result = await backend.run<Started>("list-semesters");
		expect(result.args).toBe(`/plugin/fpt-cli.mjs --root ${dir} --json list-semesters`);
		expect(result.run_as_node).toBe("");
		expect(await started(log)).toEqual(["node"]);
	});

	it("falls back to node when the runtime ignores the script and prints nothing", async () => {
		const electron = await silent("electron");
		const node = await answering("node");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: node, root: dir });
		await backend.run<Started>("list-semesters");
		expect(await started(log)).toEqual(["electron", "node"]);
	});

	it("falls back the same way for streaming commands, and keeps the session on stdin", async () => {
		const electron = await silent("electron");
		const node = await stub(
			"node",
			`echo node >> "${log}"\nread session\nprintf '{"v":${CONTRACT_VERSION},"event":"phase","phase":"files"}\\n'\n` +
				`printf '{"v":${CONTRACT_VERSION},"ok":true,"command":"import-moodle","result":{"session":%s},"warnings":[]}\\n' "$session"`,
		);
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: node, root: dir });
		const events: ImportEvent[] = [];
		const session = { cookies: [] } as unknown as Parameters<Backend["sessionCheck"]>[0];
		const run = backend.runEvents<{ session: unknown }>("import-moodle", [], (event) => events.push(event), { session });
		const { result } = await run.done;
		expect(result.session).toEqual(session);
		expect(events).toHaveLength(1);
		expect(await started(log)).toEqual(["electron", "node"]);
	});

	it("reports a clear spawn error naming both runtimes when none can run", async () => {
		const backend = new Backend({
			script: "/plugin/fpt-cli.mjs",
			execPath: join(dir, "missing-electron"),
			nodeCommand: join(dir, "missing-node"),
			root: dir,
		});
		const failure = (e: unknown) => e;
		for (const error of [
			await backend.run("list-semesters").catch(failure),
			await backend.runEvents("import-moodle", [], () => {}).done.catch(failure),
		]) {
			expect(error).toMatchObject({ code: "spawn" });
			const message = (error as Error).message;
			expect(message).toContain("missing-electron (ELECTRON_RUN_AS_NODE)");
			expect(message).toContain("missing-node");
			expect(message).toContain("CLI binary");
		}
	});

	it("does not fall back after a cancel", async () => {
		const electron = await stub("electron", `echo electron >> "${log}"\nread line\nexit 0`);
		const node = await answering("node");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: node, root: dir });
		const run = backend.runEvents("import-moodle", [], () => {});
		run.cancel();
		await expect(run.done).rejects.toMatchObject({ code: "cancelled" });
		expect(await started(log)).toEqual(["electron"]);
	});

	it("does not retry a runtime that produced output", async () => {
		const electron = await stub("electron", `echo electron >> "${log}"\nprintf 'not json\\n'\nexit 1`);
		const node = await answering("node");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: node, root: dir });
		await expect(backend.run("list-semesters")).rejects.toMatchObject({ code: "protocol" });
		expect(await started(log)).toEqual(["electron"]);
	});

	it("reports a missing script configuration as a spawn error", async () => {
		await expect(new Backend({ root: dir }).run("list-semesters")).rejects.toMatchObject({ code: "spawn" });
	});
});

describe("explicit CLI binary", () => {
	it("overrides the bundled script and receives the prefix arguments first", async () => {
		const bin = await answering("rust");
		const electron = await answering("electron");
		const backend = new Backend({ binary: bin, prefixArgs: ["--a", "b"], script: "/plugin/fpt-cli.mjs", execPath: electron, root: dir });
		const result = await backend.run<Started>("list-semesters");
		expect(result.args).toBe(`--a b --root ${dir} --json list-semesters`);
		expect(result.run_as_node).toBe("");
		expect(await started(log)).toEqual(["rust"]);
	});

	it("treats an empty or blank binary as not set", async () => {
		const electron = await answering("electron");
		const backend = new Backend({ binary: "  ", script: "/plugin/fpt-cli.mjs", execPath: electron, root: dir });
		expect((await backend.run<Started>("list-semesters")).run_as_node).toBe("1");
	});
});
