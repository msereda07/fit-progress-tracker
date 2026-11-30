// How the Backend starts the CLI: the bundled script runs on process.execPath with ELECTRON_RUN_AS_NODE=1, else on
// `node`, chosen once by a `--probe` run, and an explicit binary overrides both. The runtimes here are shell stubs that
// report how they were started: "<name>:probe" in the log is a probe, "<name>" a real command.
import { execFile } from "child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Backend, PROBE_OUTPUT, resetRuntimeChoice } from "../src/backend";
import type { ImportEvent } from "../src/contract";
import { CONTRACT_VERSION } from "../src/contract";
import type { SessionPayload } from "../src/session-model";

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

/** What a runtime does when probed: log it, then print the reply (or not) and exit with `code`. */
function probing(name: string, reply = true, code = 0, stderr = ""): string {
	return `case "$*" in *--probe) echo ${name}:probe >> "${log}"\n${reply ? `echo ${PROBE_OUTPUT}\n` : ""}${stderr ? `echo "${stderr}" >&2\n` : ""}exit ${code};; esac\n`;
}

/** A runtime that passes the probe, records its name in the log and answers with the arguments and ELECTRON_RUN_AS_NODE it saw. */
function answering(name: string, extra = ""): Promise<string> {
	return stub(
		name,
		`${probing(name)}echo ${name} >> "${log}"\n${extra}printf '{"v":${CONTRACT_VERSION},"ok":true,"command":"list-semesters","result":{"args":"%s","run_as_node":"%s"},"warnings":[]}\\n' "$*" "$ELECTRON_RUN_AS_NODE"`,
	);
}

/** A runtime that starts but ignores the script and prints nothing, like an Electron without the runAsNode fuse. */
function silent(name: string): Promise<string> {
	return stub(name, `${probing(name, false)}echo ${name} >> "${log}"\nexit 0`);
}

async function readLog(): Promise<string[]> {
	return started(log);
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
	resetRuntimeChoice();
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
			`if (process.argv[2] === "--probe") { process.stdout.write("${PROBE_OUTPUT}\\n"); process.exit(0); }\n` +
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
		expect(await started(log)).toEqual(["electron:probe", "electron"]);
	});

	it("falls back to node when the runtime cannot be spawned", async () => {
		const node = await answering("node");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: join(dir, "missing-electron"), nodeCommand: node, root: dir });
		const result = await backend.run<Started>("list-semesters");
		expect(result.args).toBe(`/plugin/fpt-cli.mjs --root ${dir} --json list-semesters`);
		expect(result.run_as_node).toBe("");
		expect(await started(log)).toEqual(["node:probe", "node"]);
	});

	it("falls back to node when the runtime is not executable", async () => {
		const electron = join(dir, "not-executable");
		await writeFile(electron, "#!/bin/sh\n");
		const node = await answering("node");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: node, root: dir });
		await backend.run<Started>("list-semesters");
		expect(await started(log)).toEqual(["node:probe", "node"]);
	});

	it("falls back to node when the runtime is too old for the CLI (probe exits non-zero)", async () => {
		const electron = await stub("electron", probing("electron", false, 78, "needs Node.js 22.19") + `echo electron >> "${log}"`);
		const node = await answering("node");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: node, root: dir });
		await backend.run<Started>("list-semesters");
		expect(await started(log)).toEqual(["electron:probe", "node:probe", "node"]);

		const none = await stub("none", probing("none", false, 78, "needs Node.js 22.19"));
		const failing = new Backend({ script: "/plugin/fpt-cli2.mjs", execPath: none, nodeCommand: join(dir, "missing-node"), root: dir });
		await expect(failing.run("list-semesters")).rejects.toMatchObject({ code: "spawn", message: expect.stringContaining("needs Node.js 22.19") });
	});

	it("probes once and reuses the choice for later commands and backends", async () => {
		const electron = await silent("electron");
		const node = await answering("node");
		const options = { script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: node, root: dir };
		await new Backend(options).run("list-semesters");
		await new Backend(options).run("list-semesters");
		await new Backend(options).runEvents("list-semesters", [], () => {}).done;
		expect(await started(log)).toEqual(["electron:probe", "node:probe", "node", "node", "node"]);
	});

	it("falls back to node when the runtime ignores the script and prints nothing", async () => {
		const electron = await silent("electron");
		const node = await answering("node");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: node, root: dir });
		await backend.run<Started>("list-semesters");
		expect(await started(log)).toEqual(["electron:probe", "node:probe", "node"]);
	});

	it("falls back the same way for streaming commands, and keeps the session on stdin", async () => {
		const electron = await silent("electron");
		const node = await stub(
			"node",
			`${probing("node")}echo node >> "${log}"\nread session\nprintf '{"v":${CONTRACT_VERSION},"event":"phase","phase":"files"}\\n'\n` +
				`printf '{"v":${CONTRACT_VERSION},"ok":true,"command":"import-moodle","result":{"session":%s},"warnings":[]}\\n' "$session"`,
		);
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: node, root: dir });
		const events: ImportEvent[] = [];
		const session = { cookies: [] } as unknown as Parameters<Backend["sessionCheck"]>[0];
		const run = backend.runEvents<{ session: unknown }>("import-moodle", [], (event) => events.push(event), { session });
		const { result } = await run.done;
		expect(result.session).toEqual(session);
		expect(events).toHaveLength(1);
		expect(await started(log)).toEqual(["electron:probe", "node:probe", "node"]);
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
			expect(message).toContain("Install Node.js 22.19 or newer");
		}
	});

	it("does not fall back after a cancel", async () => {
		const electron = await stub(
			"electron",
			`${probing("electron")}echo electron >> "${log}"\nprintf '{"v":${CONTRACT_VERSION},"event":"phase","phase":"files"}\\n'\nread line\nexit 0`,
		);
		const node = await answering("node");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: node, root: dir });
		let started!: () => void;
		const running = new Promise<void>((resolveStarted) => { started = resolveStarted; });
		const run = backend.runEvents("import-moodle", [], () => started());
		await running;
		run.cancel();
		await expect(run.done).rejects.toMatchObject({ code: "cancelled" });
		expect(await readLog()).toEqual(["electron:probe", "electron"]);
	});

	it("does not start anything for a run cancelled before the runtime is chosen", async () => {
		const electron = await answering("electron");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: "node", root: dir });
		const run = backend.runEvents("import-moodle", [], () => {});
		run.cancel();
		await expect(run.done).rejects.toMatchObject({ code: "cancelled" });
		expect(await readLog()).toEqual(["electron:probe"]);
	});

	it("does not retry a runtime that produced output", async () => {
		const electron = await stub("electron", `${probing("electron")}echo electron >> "${log}"\nprintf 'not json\\n'\nexit 1`);
		const node = await answering("node");
		const backend = new Backend({ script: "/plugin/fpt-cli.mjs", execPath: electron, nodeCommand: node, root: dir });
		await expect(backend.run("list-semesters")).rejects.toMatchObject({ code: "protocol" });
		expect(await readLog()).toEqual(["electron:probe", "electron"]);
	});

	it("reports a CLI that starts and crashes before its first line once, as a protocol error with its stderr", async () => {
		const crash = await stub(
			"electron",
			`${probing("electron")}echo electron >> "${log}"\ncase "$*" in *--events*) read session;; esac\necho "TypeError: boom" >&2\nexit 1`,
		);
		const node = await answering("node");
		const options = { script: "/plugin/fpt-cli.mjs", execPath: crash, nodeCommand: node, root: dir };
		const session = { cookies: [{ name: "MoodleSession", value: "SECRET" }] } as unknown as Parameters<Backend["sessionCheck"]>[0];

		const streamed = await new Backend(options).runEvents("import-moodle", [], () => {}, { session }).done.catch((e: unknown) => e);
		expect(streamed).toMatchObject({ code: "protocol", message: expect.stringContaining("TypeError: boom") });
		const oneShot = await new Backend(options).run("list-semesters").catch((e: unknown) => e);
		expect(oneShot).toMatchObject({ code: "protocol", message: expect.stringContaining("TypeError: boom") });

		// One probe, one run per command, and node never started: the session is not sent twice.
		expect(await readLog()).toEqual(["electron:probe", "electron", "electron"]);
	});

	it("reports output over the buffer limit as a protocol error, not a spawn error", async () => {
		const flood = await stub("flood", `head -c 70000000 /dev/zero | tr '\\000' a`);
		const backend = new Backend({ binary: flood, root: dir });
		await expect(backend.run("list-semesters")).rejects.toMatchObject({ code: "protocol" });
	});

	it("reports a missing script configuration as a spawn error", async () => {
		await expect(new Backend({ root: dir }).run("list-semesters")).rejects.toMatchObject({ code: "spawn" });
	});
});

describe("crawl depth", () => {
	it("passes the configured depth to Moodle checks, and nothing without one", async () => {
		const bin = await stub(
			"depth",
			`${probing("depth")}printf '{"v":${CONTRACT_VERSION},"ok":true,"command":"check-moodle","result":{"args":"%s"},"warnings":[]}\\n' "$*"`,
		);
		const session = { cookies: [] } as unknown as SessionPayload;
		const url = "https://moodle.vut.cz/course/view.php?id=1";
		const args = async (depth?: number) =>
			((await new Backend({ binary: bin, root: dir, depth }).checkMoodle(session, url, null, null)) as unknown as { args: string }).args;
		expect(await args(3)).toBe(`--root ${dir} --json --events --session-stdin check-moodle --url ${url} --depth 3`);
		expect(await args()).not.toContain("--depth");
	});

	it("passes the fetch whitelist as comma lists, an empty list as an empty value", async () => {
		const bin = await stub(
			"whitelist",
			`${probing("whitelist")}printf '{"v":${CONTRACT_VERSION},"ok":true,"command":"check-moodle","result":{"args":"%s"},"warnings":[]}\\n' "$*"`,
		);
		const session = { cookies: [] } as unknown as SessionPayload;
		const url = "https://moodle.vut.cz/course/view.php?id=1";
		const backend = new Backend({ binary: bin, root: dir, depth: 1, allowHosts: ["moodle.vut.cz", "fit.vut.cz"], allowActivities: [] });
		const { args } = (await backend.checkMoodle(session, url, null, null)) as unknown as { args: string };
		expect(args).toBe(`--root ${dir} --json --events --session-stdin check-moodle --url ${url} --depth 1 --allow-hosts moodle.vut.cz,fit.vut.cz --allow-activities `);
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

describe("real bundled CLI (packages/cli/dist/cli.mjs; build it with pnpm --filter fit-progress-tracker build)", () => {
	const cli = resolve(__dirname, "../../packages/cli/dist/cli.mjs");

	it("answers a session command with a payload on stdin through the bundled-script path", async () => {
		// Default runtime: process.execPath with ELECTRON_RUN_AS_NODE=1; no `binary`, and `node` is not available as a fallback.
		const backend = new Backend({ script: cli, nodeCommand: join(dir, "missing-node"), root: dir });
		const session = { v: 1, origin: "https://moodle.vut.cz", cookies: [] } as unknown as Parameters<Backend["sessionCheck"]>[0];
		// An empty cookie list is a well-formed payload with no Moodle session: the CLI answers with an auth_expired envelope.
		await expect(backend.sessionCheck(session)).rejects.toMatchObject({
			code: "auth_expired",
			command: "session-check",
			message: expect.stringContaining("missing-moodle-cookies"),
		});
		expect(await new Backend({ script: cli, root: dir }).run("list-semesters")).toEqual({ semesters: [] });
	});

	it("prints the probe reply, and exits 78 with no stdout on a Node older than 22.19", async () => {
		const run = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
			execFile(process.execPath, args, (error, stdout, stderr) => {
				done({ code: error ? (error.code as number) : 0, stdout, stderr });
			});
		});
		expect(await run([cli, "--probe"])).toMatchObject({ code: 0, stdout: `${PROBE_OUTPUT}\n` });
		const old = join(dir, "old-node.cjs");
		await writeFile(old, "Object.defineProperty(process.versions, 'node', { value: '22.18.0' });\n");
		const result = await run(["--require", old, cli, "--probe"]);
		expect(result).toMatchObject({ code: 78, stdout: "" });
		expect(result.stderr).toContain("22.19");
	});
});
