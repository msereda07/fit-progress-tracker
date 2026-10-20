// Black-box harness: runs the CLI named by FPT_BIN (Rust or TypeScript) exactly as the Rust
// integration tests ran CARGO_BIN_EXE_fit-progress-tracker.

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished } from "vitest";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const FIXTURES = path.join(REPO, "tests/fixtures");

/** CLI under test; defaults to the Rust debug build. */
export const BIN = process.env.FPT_BIN ?? path.join(REPO, "target/debug/fit-progress-tracker");

/** Rust `String::from_utf8(..).unwrap()`: throws on invalid UTF-8 instead of substituting U+FFFD. */
export function strictUtf8(buf: Uint8Array): string {
	return new TextDecoder("utf-8", { fatal: true }).decode(buf);
}

/** Rust `fs::read_to_string(..).unwrap()`. */
export function readText(file: string): string {
	return strictUtf8(fs.readFileSync(file));
}

export interface CliOutput {
	status: number | null;
	stdout: string;
	stderr: string;
	stdoutBytes: Buffer;
	stderrBytes: Buffer;
}

export interface RunOptions {
	stdin?: string | Buffer;
	env?: NodeJS.ProcessEnv;
	cwd?: string;
}

/** Runs the CLI to completion (Rust `Command::output()`); stdin is closed after writing `stdin`. */
export function runCli(args: readonly string[], options: RunOptions = {}): CliOutput {
	const result = spawnSync(BIN, args, {
		input: options.stdin ?? "",
		env: options.env ?? process.env,
		cwd: options.cwd,
		maxBuffer: 256 * 1024 * 1024,
	});
	if (result.error) throw result.error;
	return {
		status: result.status,
		stdout: strictUtf8(result.stdout),
		stderr: strictUtf8(result.stderr),
		stdoutBytes: result.stdout,
		stderrBytes: result.stderr,
	};
}

/** Starts the CLI with piped stdio for tests that keep stdin open (shell, cancel, session payload). */
export function spawnCli(args: readonly string[], options: Omit<RunOptions, "stdin"> = {}): ChildProcessWithoutNullStreams {
	const child = spawn(BIN, args, { env: options.env ?? process.env, cwd: options.cwd, stdio: "pipe" });
	onTestFinished(() => {
		if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
	});
	return child;
}

/** Collects a spawned child's output once it exits. Attach before writing to stdin. */
export function finished(child: ChildProcessWithoutNullStreams): Promise<CliOutput> {
	const out: Buffer[] = [];
	const err: Buffer[] = [];
	child.stdout.on("data", (b: Buffer) => out.push(b));
	child.stderr.on("data", (b: Buffer) => err.push(b));
	return new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (status) => {
			const stdoutBytes = Buffer.concat(out);
			const stderrBytes = Buffer.concat(err);
			try {
				resolve({ status, stdout: strictUtf8(stdoutBytes), stderr: strictUtf8(stderrBytes), stdoutBytes, stderrBytes });
			} catch (error) {
				reject(error);
			}
		});
	});
}

/** JSON-mode contract shared by every `--json` call: one stdout line, empty stderr, ok matches the exit code. */
export function envelope(output: CliOutput): any {
	const stdout = strictUtf8(output.stdoutBytes);
	expect(strictUtf8(output.stderrBytes), "stderr must be empty in JSON mode").toBe("");
	const lines = stdout.endsWith("\n") ? stdout.slice(0, -1).split("\n") : stdout.split("\n");
	expect(lines.length, stdout).toBe(1);
	const value = JSON.parse(lines[0] ?? "");
	expect(value.v).toBe(1);
	expect(value.ok, JSON.stringify(value)).toBe(output.status === 0);
	return value;
}

let next = 0;

/** Temporary directory removed after the current test (Rust `FixtureDir` / `Workspace`). */
export class FixtureDir {
	readonly path: string;

	constructor(prefix = "fpt-moodle") {
		this.path = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-${process.pid}-${next++}-`));
		onTestFinished(() => fs.rmSync(this.path, { recursive: true, force: true }));
	}

	join(...parts: string[]): string {
		return path.join(this.path, ...parts);
	}

	write(relative: string, bytes: string | Uint8Array): void {
		const file = path.join(this.path, relative);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, bytes);
	}
}

/** Reads a checked-in fixture, e.g. `fixture("moodle/ial-course.html")`. */
export function fixture(relative: string): string {
	return readText(path.join(FIXTURES, relative));
}

/** The saved IAL Moodle collection used by the Rust tests (`tests/support/mod.rs` `collection()`). */
export function collection(): FixtureDir {
	const dir = new FixtureDir();
	dir.write("course.html", fixture("moodle/ial-course.html"));
	dir.write("Přednášky/section.html", fixture("moodle/ial-section.html"));
	dir.write("Přednášky/Prezentace k přednáškám/activity.html", fixture("moodle/ial-presentations.html"));
	dir.write("Domácí úlohy/Zadání_1_domácí_úlohy/activity.html", fixture("moodle/ial-assignment.html"));
	for (const name of ["01_2026_Uvod_a_slozitost.pdf", "02_2026_ADT_seznamy.pdf", "03_2026_Zasobnik_fronta.pdf"]) {
		dir.write(`Přednášky/Prezentace k přednáškám/${name}`, `%PDF-1.4\n${name}\n`);
	}
	return dir;
}

/** Rejects if `promise` has not settled within `ms`; the only wait allowed in streaming tests. */
export function withDeadline<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms: ${what}`)), ms);
	});
	return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/** Splits NDJSON stdout into parsed values (Rust `stdout.lines().map(serde_json::from_str)`). */
export function ndjson(stdout: string | Uint8Array): any[] {
	const lines = (typeof stdout === "string" ? stdout : strictUtf8(stdout)).split("\n");
	if (lines[lines.length - 1] === "") lines.pop();
	return lines.map((line) => {
		try {
			return JSON.parse(line);
		} catch (error) {
			throw new Error(`${JSON.stringify(line)}: ${error}`);
		}
	});
}

/** Byte-order comparison, matching Rust `BTreeMap<String, _>` iteration. */
export function byteOrder(a: string, b: string): number {
	return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/** Every regular file under `root` keyed by relative path, in Rust `BTreeMap` order (`support::snapshot`). */
export function snapshot(root: string): Map<string, Buffer> {
	const found: [string, Buffer][] = [];
	const walk = (dir: string): void => {
		for (const name of fs.readdirSync(dir)) {
			const full = path.join(dir, name);
			const meta = fs.lstatSync(full);
			if (meta.isDirectory()) walk(full);
			else if (meta.isFile()) found.push([path.relative(root, full), fs.readFileSync(full)]);
		}
	};
	walk(root);
	found.sort(([a], [b]) => byteOrder(a, b));
	return new Map(found);
}
