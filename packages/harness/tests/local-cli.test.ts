// Port of tests/local_cli.rs: one `it` per Rust #[test], same names, same assertions.
// Runs whatever binary FPT_BIN names (default: the Rust debug build).

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { describe, expect, it } from "vitest";
import { finished, FixtureDir, runCli, spawnCli, type CliOutput } from "../src/index.js";

// ---------------------------------------------------------------------------------------------
// Helpers mirroring the Rust file's `Workspace`, `cli`, `shell`, `manual_subject`, `manual_command`
// ---------------------------------------------------------------------------------------------

function workspace(): FixtureDir {
	return new FixtureDir("fit-progress-tracker");
}

/** `cli(root, args)`: one-shot invocation with `--root <root>`. */
function cli(root: FixtureDir, args: readonly string[]): CliOutput {
	return runCli(["--root", root.path, ...args]);
}

/** `shell(root, input)`: interactive shell fed `input`, then stdin closes. */
function shell(root: FixtureDir, input: string): CliOutput {
	return runCli(["--root", root.path], { stdin: input });
}

function manualSubject(root: FixtureDir): string {
	const output = cli(root, ["create-subject", "--semester", "2026-2027/winter", "--code", "IZP", "--title", "Intro"]);
	expect(output.status, output.stderr).toBe(0);
	return root.join("2026-2027/winter/IZP-Intro");
}

function manualCommand(root: FixtureDir, command: string, extra: readonly string[]): CliOutput {
	return cli(root, [command, "--semester", "2026-2027/winter", "--subject", "IZP", ...extra]);
}

/** Rust `output.status.success()` asserted, with stderr as the failure message. */
function success(output: CliOutput, message?: string): void {
	expect(output.status, message ?? output.stderr).toBe(0);
}

/** Rust `!output.status.success()` asserted. */
function failure(output: CliOutput, message?: string): void {
	expect(output.status, message ?? output.stdout).not.toBe(0);
}

const read = (file: string): string => fs.readFileSync(file, "utf8");
const readBytes = (file: string): Buffer => fs.readFileSync(file);
const bytesOf = (text: string): Buffer => Buffer.from(text, "utf8");

/**
 * Minimal TOML reader for the assertions that use `toml_edit::DocumentMut` in Rust. It handles the
 * subset the CLI writes and the tests hand-edit: bare keys, literal/basic strings, integers,
 * booleans, flat arrays, `[table]` and `[[array.of.tables]]` headers and trailing comments.
 * (The harness has no TOML dependency; the production parser lives in packages/core.)
 */
function parseToml(text: string): any {
	const root: any = {};
	let current: any = root;
	const open = (segments: string[], array: boolean): any => {
		let node = root;
		segments.forEach((segment, index) => {
			const last = index === segments.length - 1;
			if (!last) {
				const existing = node[segment];
				node = Array.isArray(existing) ? existing[existing.length - 1] : (node[segment] ??= {});
				return;
			}
			if (array) {
				const list: any[] = (node[segment] ??= []);
				const table = {};
				list.push(table);
				node = table;
			} else {
				node = node[segment] ??= {};
			}
		});
		return node;
	};
	const value = (source: string, start: number): [unknown, number] => {
		let i = start;
		while (source[i] === " " || source[i] === "\t") i++;
		const c = source[i];
		if (c === "'") {
			const end = source.indexOf("'", i + 1);
			if (end < 0) throw new Error(`unterminated literal string: ${source}`);
			return [source.slice(i + 1, end), end + 1];
		}
		if (c === '"') {
			let out = "";
			for (i++; i < source.length; i++) {
				const ch = source[i];
				if (ch === '"') return [out, i + 1];
				if (ch === "\\") {
					const esc = source[++i];
					if (esc === "n") out += "\n";
					else if (esc === "t") out += "\t";
					else if (esc === "r") out += "\r";
					else if (esc === "u") {
						out += String.fromCodePoint(Number.parseInt(source.slice(i + 1, i + 5), 16));
						i += 4;
					} else out += esc;
				} else out += ch;
			}
			throw new Error(`unterminated basic string: ${source}`);
		}
		if (c === "[") {
			const items: unknown[] = [];
			i++;
			for (;;) {
				while (source[i] === " " || source[i] === "\t") i++;
				if (source[i] === "]") return [items, i + 1];
				const [item, next] = value(source, i);
				items.push(item);
				i = next;
				while (source[i] === " " || source[i] === "\t") i++;
				if (source[i] === ",") i++;
			}
		}
		const rest = /^[^\s,\]#]+/.exec(source.slice(i));
		if (!rest) throw new Error(`bad TOML value: ${source}`);
		const token = rest[0];
		const end = i + token.length;
		if (token === "true") return [true, end];
		if (token === "false") return [false, end];
		if (/^[+-]?\d[\d_]*$/.test(token)) return [Number.parseInt(token.replaceAll("_", ""), 10), end];
		throw new Error(`unsupported TOML value: ${token}`);
	};
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) continue;
		let m = /^\[\[\s*([A-Za-z0-9_.-]+)\s*\]\]\s*(#.*)?$/.exec(line);
		if (m) {
			current = open(m[1]!.split("."), true);
			continue;
		}
		m = /^\[\s*([A-Za-z0-9_.-]+)\s*\]\s*(#.*)?$/.exec(line);
		if (m) {
			current = open(m[1]!.split("."), false);
			continue;
		}
		const eq = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
		if (!eq) throw new Error(`unsupported TOML line: ${line}`);
		const [parsed, end] = value(line, eq[0].length);
		const tail = line.slice(end).trim();
		if (tail !== "" && !tail.startsWith("#")) throw new Error(`trailing TOML content: ${line}`);
		current[eq[1]!] = parsed;
	}
	return root;
}

/** Line-at-a-time stdout reader (Rust `BufReader::read_line`), bounded by a timeout per line. */
class LineReader {
	private buffer = "";
	private readonly lines: string[] = [];
	private waiter: { resolve: (line: string) => void; reject: (error: Error) => void } | undefined;
	private ended = false;

	constructor(child: ChildProcessWithoutNullStreams) {
		const decoder = new StringDecoder("utf8");
		child.stdout.on("data", (chunk: Buffer) => {
			this.buffer += decoder.write(chunk);
			let newline = this.buffer.indexOf("\n");
			while (newline >= 0) {
				this.lines.push(this.buffer.slice(0, newline + 1));
				this.buffer = this.buffer.slice(newline + 1);
				newline = this.buffer.indexOf("\n");
			}
			this.flush();
		});
		child.stdout.on("end", () => {
			this.ended = true;
			this.flush();
		});
	}

	private flush(): void {
		if (!this.waiter) return;
		const next = this.lines.shift();
		if (next !== undefined) {
			const { resolve } = this.waiter;
			this.waiter = undefined;
			resolve(next);
		} else if (this.ended) {
			const { reject } = this.waiter;
			this.waiter = undefined;
			reject(new Error(`stdout closed before a full line (partial: ${JSON.stringify(this.buffer)})`));
		}
	}

	next(timeoutMs = 30_000): Promise<string> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.waiter = undefined;
				reject(new Error(`timed out waiting for a stdout line (buffered: ${JSON.stringify(this.buffer)})`));
			}, timeoutMs);
			this.waiter = {
				resolve: (line) => {
					clearTimeout(timer);
					resolve(line);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			};
			this.flush();
		});
	}
}

const SELECTOR_TREE =
	"code = 'IZP'\ntitle = 'Intro'\n[[sections]]\nid = 'week-one'\ntitle = 'One'\n[[sections]]\nid = 'week-two'\ntitle = 'Two'\n[[items]]\nid = 'one'\nsection = 'week-one'\nkind = 'task'\ntitle = 'Project'\ndone = false # parent note\n[[items.subtasks]]\ntitle = 'Finished'\ndone = true\n[[items.subtasks]]\ntitle = 'Research'\ndone = false # research note\n[[items.subtasks.subtasks]]\ntitle = 'Read'\ndone = false # child note\n[[items]]\nid = 'two'\nsection = 'week-two'\nkind = 'task'\ntitle = 'Project'\ndone = false\n[[items.subtasks]]\ntitle = 'Research'\ndone = false\n[[items.subtasks.subtasks]]\ntitle = 'Read'\ndone = false\n";

const PROGRESS_TREE =
	"# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\nrating = 99 # inactive parent\ndone = false\n[[items.subtasks]]\ntitle = 'Finished'\nrating = 4\ndone = true\n[[items.subtasks]]\ntitle = 'Research'\nrating = 88 # inactive intermediate\ndone = false\n[[items.subtasks.subtasks]]\ntitle = 'Read'\nrating = 6\ndone = false # keep child\n[[items.subtasks.subtasks]]\ntitle = 'Unrated'\ndone = false\n";

const REFRESH_TREE =
	"# student\ncode = 'IZP'\ntitle = 'Intro'\nprivate = 'leave me'\nprogress = '[          ] not rated' # subject bar\nunrated = 9 # coverage\n[[sections]]\nid = 'week'\ntitle = 'Week'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\nrating = 99 # inactive\ndone = false\nprogress = '[          ] not rated' # parent bar\n[[items.subtasks]]\ntitle = 'Research'\ndone = false\nprogress = '[          ] not rated' # nested bar\n[[items.subtasks.subtasks]]\ntitle = 'Read'\nrating = 4 # student estimate\ndone = false # hand state\nprivate = 'child note'\n[[items.subtasks.subtasks]]\ntitle = 'Zero'\nrating = 0 # rated zero\ndone = true\n[[items.subtasks.subtasks]]\ntitle = 'Unrated'\ndone = false\n";

// ---------------------------------------------------------------------------------------------

describe("local_cli", () => {
	it("shell_semester_switch_and_listing_survive_restart_without_subject_preference", () => {
		const root = workspace();
		const winter = manualSubject(root);
		const summer = cli(root, ["create-subject", "--semester", "2026-2027/summer", "--code", "IFJ", "--title", "Languages"]);
		success(summer);
		expect(fs.existsSync(root.join(".fpt.toml"))).toBe(false);
		success(cli(root, ["list-subjects", "--semester", "2026-2027/winter"]));
		success(manualCommand(root, "list-items", []));
		expect(fs.existsSync(root.join(".fpt.toml"))).toBe(false);
		const first = shell(root, "2026-2027/winter\nlist-subjects\nsemester 2026-2027/summer\nlist-subjects\nexit\n");
		success(first);
		let out = first.stdout;
		expect(out, out).toContain("IZP Intro");
		expect(out, out).toContain("IFJ Languages");
		expect(out.indexOf("IZP Intro"), out).toBeLessThan(out.indexOf("IFJ Languages"));
		const preference = root.join(".fpt.toml");
		const pref = read(preference);
		const doc = parseToml(pref);
		expect(Object.keys(doc).length, `preference must contain only last_semester: ${pref}`).toBe(1);
		expect(doc.last_semester).toBe("2026-2027/summer");
		expect(read(`${winter}/IZP.toml`)).not.toContain("last_semester");
		const second = shell(root, "\nlist-subjects\nexit\n");
		success(second);
		out = second.stdout;
		expect(out, out).toContain("2026-2027/summer");
		expect(out, out).toContain("IFJ Languages");
		expect(out, out).not.toContain("IZP Intro");
		const fallback = cli(root, ["list-subjects"]);
		expect(fallback.stdout).toContain("IFJ Languages");
		const explicit = cli(root, ["list-subjects", "--semester", "2026-2027/winter"]);
		expect(explicit.stdout).toContain("IZP Intro");
	});

	it("shell_semester_rejects_malformed_preference_and_invalid_selection", () => {
		const root = workspace();
		const empty = shell(root, "bad\n2026-2027/winter\nexit\n");
		success(empty);
		const pref = root.join(".fpt.toml");
		const original = readBytes(pref);
		const bad = "last_semester = '2026-2028/winter'\n";
		fs.writeFileSync(pref, bad);
		let result = shell(root, "exit\n");
		let error = result.stderr;
		failure(result, error);
		expect(error, error).toContain(".fpt.toml");
		expect(error, error).toContain("last_semester");
		expect(readBytes(pref)).toEqual(bytesOf(bad));
		fs.writeFileSync(pref, "last_semester = [\n");
		result = shell(root, "exit\n");
		error = result.stderr;
		failure(result, error);
		expect(error, error).toContain("line");
		expect(error, error).toContain("column");
		fs.writeFileSync(pref, original);
	});

	it("legacy_preference_is_untouched_and_not_used", () => {
		const root = workspace();
		const winter = `${manualSubject(root)}/IZP.toml`;
		const summer = cli(root, ["create-subject", "--semester", "2026-2027/summer", "--code", "IFJ", "--title", "Languages"]);
		success(summer);
		const winterBytes = readBytes(winter);
		const legacy = root.join(".fit-progress-tracker.toml");
		const malformed = bytesOf("last_semester = [\nprivate = 'do not touch'\n");
		fs.writeFileSync(legacy, malformed);

		const missing = cli(root, ["list-subjects"]);
		failure(missing);
		expect(missing.stderr).toContain("missing --semester");
		expect(fs.existsSync(root.join(".fpt.toml"))).toBe(false);
		const explicit = cli(root, ["list-subjects", "--semester", "2026-2027/winter"]);
		success(explicit);
		expect(explicit.stdout).toContain("IZP Intro");
		expect(readBytes(legacy)).toEqual(malformed);

		const first = shell(root, "2026-2027/winter\nsemester 2026-2027/summer\nexit\n");
		success(first);
		const pref = root.join(".fpt.toml");
		const doc = parseToml(read(pref));
		expect(Object.keys(doc).length).toBe(1);
		expect(doc.last_semester).toBe("2026-2027/summer");
		const restart = shell(root, "\nlist-subjects\nexit\n");
		success(restart);
		expect(restart.stdout).toContain("IFJ Languages");
		const fallback = cli(root, ["list-subjects"]);
		success(fallback);
		expect(fallback.stdout).toContain("IFJ Languages");
		expect(fallback.stdout).not.toContain("IZP Intro");
		expect(readBytes(legacy)).toEqual(malformed);
		expect(readBytes(winter)).toEqual(winterBytes);
	});

	it("legacy_preference_does_not_replace_malformed_new_preference", () => {
		const root = workspace();
		manualSubject(root);
		const legacy = root.join(".fit-progress-tracker.toml");
		const old = bytesOf("last_semester = [\n");
		fs.writeFileSync(legacy, old);
		const pref = root.join(".fpt.toml");
		const malformed = bytesOf("last_semester = [\n");
		fs.writeFileSync(pref, malformed);
		const restart = shell(root, "");
		failure(restart);
		expect(restart.stderr).toContain(".fpt.toml");
		const explicit = cli(root, ["list-subjects", "--semester", "2026-2027/winter"]);
		success(explicit);
		expect(readBytes(pref)).toEqual(malformed);
		expect(readBytes(legacy)).toEqual(old);
	});

	it("shell_prompts_missing_inputs_and_uses_quoted_titles", () => {
		const root = workspace();
		const dir = manualSubject(root);
		success(manualCommand(root, "add-section", ["--title", "Week One"]));
		const output = shell(
			root,
			"2026-2027/winter\nadd\nIZP\nweek-one\ntask\nRead chapter one\nrate --subject IZP\nmanual-1\n7\ndone\nIZP\nmanual-1\nadd --subject IZP --section week-one --kind task --title \"My \\\"quoted\\\" notes\"\nlist-items --subject IZP\nexit\n",
		);
		const out = output.stdout;
		success(output);
		expect(out, out).toContain("Read chapter one");
		expect(out, out).toContain("rating=7 done=true");
		expect(out, out).toContain('My "quoted" notes');
		expect(read(`${dir}/IZP.toml`)).toContain("rating = 7");
		failure(cli(root, ["rate", "--subject", "IZP", "--item", "manual-1"]), "one-shot must not prompt");
		const help = cli(root, ["--help"]);
		const text = help.stdout;
		for (const command of [
			"create-subject",
			"list-semesters",
			"list-subjects",
			"add-section",
			"list-sections",
			"add",
			"list-items",
			"register",
			"rate",
			"done",
			"semester",
			"exit",
			"--root",
		]) {
			expect(text, `missing ${command}: ${text}`).toContain(command);
		}
	});

	it("help_and_help_flag_show_the_same_readable_command_list", () => {
		const root = workspace();
		const named = cli(root, ["help"]);
		const flagged = cli(root, ["--help"]);
		success(named);
		success(flagged);
		expect(named.stdoutBytes).toEqual(flagged.stdoutBytes);
		const text = named.stdout;
		expect(text.startsWith("Commands:\n"), text).toBe(true);
		expect(text, text).toContain("\n  create-subject ");
		expect(text, text).toContain("\n  rate ");
		expect(text, text).toContain("\n  done ");
		expect(text, text).toContain("\nOptions:\n");
	});

	it("shell_reloads_external_edits_and_survives_parse_errors", async () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		const child = spawnCli(["--root", root.path]);
		child.stdin.on("error", () => {});
		const lines = new LineReader(child);
		const done = finished(child);
		await lines.next(); // Available semesters
		await lines.next(); // semester listing
		child.stdin.write("2026-2027/winter\n");
		let line = await lines.next(); // active semester after selection
		expect(line, line).toContain("Active semester");
		fs.writeFileSync(
			manifest,
			"code = 'IZP'\ntitle = 'Externally edited'\n[[items]]\nid = 'external'\nsection = 'week'\nkind = 'task'\ntitle = 'Disk first'\ndone = false\n",
		);
		child.stdin.write("list-items --subject IZP\n");
		line = await lines.next();
		expect(line, line).toContain("Disk first");
		const broken = "code = 'IZP'\ntitle = [\n";
		fs.writeFileSync(manifest, broken);
		child.stdin.write("done --subject IZP --item external\n");
		child.stdin.write("--help\n");
		line = await lines.next(); // derived subject bar from list-items
		expect(line, line).toContain("unrated");
		line = await lines.next();
		expect(line, line).toContain("Commands:"); // command failed and shell accepted next command
		fs.writeFileSync(
			manifest,
			"code = 'IZP'\ntitle = 'Repaired'\n[[items]]\nid = 'external'\nsection = 'week'\nkind = 'task'\ntitle = 'Repaired item'\ndone = false\n",
		);
		child.stdin.write("done --subject IZP --item external\nexit\n");
		child.stdin.end();
		const result = await done;
		const err = result.stderr;
		expect(result.status, err).toBe(0);
		expect(err, err).toContain("IZP.toml");
		expect(err, err).toContain("line");
		expect(err, err).toContain("column");
		expect(read(manifest)).toContain("done = true");
	});

	it("create_subject_keeps_existing_manifest", () => {
		const root = workspace();
		const manifest = root.join("2026-2027/winter/IZP-Introduction-to-Programming/IZP.toml");
		const args = ["create-subject", "--semester", "2026-2027/winter", "--code", "IZP", "--title", "Introduction-to-Programming"];
		const created = cli(root, args);
		expect(created.status, `create failed: ${created.stderr}`).toBe(0);
		const original = readBytes(manifest);
		const listed = cli(root, ["list-subjects", "--semester", "2026-2027/winter"]);
		expect(listed.status, `list failed: ${listed.stderr}`).toBe(0);
		const output = listed.stdout;
		expect(output).toContain("IZP");
		expect(output).toContain("Introduction-to-Programming");
		const repeated = cli(root, args);
		failure(repeated, "duplicate create must fail");
		expect(readBytes(manifest)).toEqual(original);
	});

	it("lists_both_terms_and_uses_current_directory_by_default", () => {
		const root = workspace();
		for (const term of ["winter", "summer"]) {
			const output = runCli(["create-subject", "--semester", `2026-2027/${term}`, "--code", "IZP", "--title", "Intro"], {
				cwd: root.path,
			});
			success(output);
		}
		const output = cli(root, ["list-semesters"]);
		const text = output.stdout;
		expect(output.status).toBe(0);
		expect(text).toContain("2026-2027/winter");
		expect(text).toContain("2026-2027/summer");
	});

	it("unrelated_root_symlinks_do_not_block_semester_listing_or_shell", () => {
		const root = workspace();
		manualSubject(root);
		fs.symlinkSync("2026-2027", root.join("latest"));
		fs.symlinkSync("2026-2027", root.join("2027-2028"));
		fs.symlinkSync("winter", root.join("2026-2027/summer"));
		const listed = cli(root, ["list-semesters"]);
		success(listed);
		expect(listed.stdout.trim()).toBe("2026-2027/winter");
		const session = shell(root, "2026-2027/winter\nlist-subjects\nexit\n");
		success(session);
		expect(session.stdout).toContain("IZP Intro");
	});

	it("rejects_invalid_paths_and_duplicate_codes_without_touching_existing_files", () => {
		const root = workspace();
		for (const [semester, code, title] of [
			["../winter", "IZP", "Intro"],
			["2026-2028/winter", "IZP", "Intro"],
			["2026-2027/fall", "IZP", "Intro"],
			["2026-2027/winter", "../IZP", "Intro"],
			["2026-2027/winter", "IZP", "../escape"],
		] as const) {
			failure(cli(root, ["create-subject", "--semester", semester, "--code", code, "--title", title]));
		}
		success(cli(root, ["create-subject", "--semester", "2026-2027/winter", "--code", "IZP", "--title", "Intro"]));
		const manifest = root.join("2026-2027/winter/IZP-Intro/IZP.toml");
		const before = readBytes(manifest);
		failure(cli(root, ["create-subject", "--semester", "2026-2027/winter", "--code", "IZP", "--title", "Other"]));
		expect(readBytes(manifest)).toEqual(before);
	});

	it("repeated_title_separators_create_safe_subject_section_and_note_names", () => {
		const root = workspace();
		const created = cli(root, ["create-subject", "--semester", "2026-2027/winter", "--code", "IZP", "--title", "  Week--One__  "]);
		success(created);
		const dir = root.join("2026-2027/winter/IZP-Week-One");
		expect(fs.existsSync(`${dir}/IZP.toml`)).toBe(true);
		const section = manualCommand(root, "add-section", ["--title", "  Week  Two-- "]);
		success(section);
		expect(section.stdout.trim()).toBe("week-two");
		const note = manualCommand(root, "add", ["--section", "week-two", "--kind", "note", "--title", "  Read__ More-- "]);
		success(note);
		expect(fs.existsSync(`${dir}/read-more.md`)).toBe(true);
		for (const bad of ["   --__  ", "Chapter/One", "Chapter\\One", "Chapter.One"]) {
			failure(manualCommand(root, "add-section", ["--title", bad]), bad);
		}
	});

	it("malformed_manifest_reports_location_and_preserves_bytes", () => {
		const root = workspace();
		success(cli(root, ["create-subject", "--semester", "2026-2027/winter", "--code", "IZP", "--title", "Intro"]));
		const manifest = root.join("2026-2027/winter/IZP-Intro/IZP.toml");
		const malformed = bytesOf("code = 'IZP'\ntitle = [\n");
		fs.writeFileSync(manifest, malformed);
		const output = cli(root, ["list-subjects", "--semester", "2026-2027/winter"]);
		const error = output.stderr;
		expect(output.status, error).not.toBe(0);
		expect(error, error).toContain("IZP.toml");
		expect(error, error).toContain("line");
		expect(error, error).toContain("column");
		expect(readBytes(manifest)).toEqual(malformed);
	});

	it("unrelated_toml_is_not_a_subject_manifest", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		fs.writeFileSync(`${dir}/settings.toml`, "code = 'IZP'\ntitle = 'Imposter'\n");
		const list = cli(root, ["list-subjects", "--semester", "2026-2027/winter"]);
		success(list);
		expect(list.stdout.startsWith("IZP Intro [          ] not rated")).toBe(true);
		fs.writeFileSync(`${dir}/settings.toml`, "not valid = [\n");
		const fixture = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\ndone = false\n";
		fs.writeFileSync(manifest, fixture);
		for (const output of [
			cli(root, ["list-subjects", "--semester", "2026-2027/winter"]),
			manualCommand(root, "rate", ["--item", "one", "--rating", "3"]),
			manualCommand(root, "done", ["--item", "one"]),
			cli(root, ["create-subject", "--semester", "2026-2027/winter", "--code", "IFJ", "--title", "Languages"]),
		]) {
			success(output);
		}
		expect(read(manifest)).toContain("done = true");
		expect(read(`${dir}/settings.toml`)).toBe("not valid = [\n");
		fs.rmSync(manifest);
		const absent = manualCommand(root, "done", ["--item", "one"]);
		failure(absent);
		expect(absent.stderr).toContain("subject not found");
	});

	it("real_manifest_with_mismatched_code_is_not_selected_or_overwritten", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		const wrong = "code = 'IFJ'\ntitle = 'Wrong'\n[[items]]\nid = 'one'\ndone = false\n";
		fs.writeFileSync(manifest, wrong);
		for (const output of [
			cli(root, ["list-subjects", "--semester", "2026-2027/winter"]),
			manualCommand(root, "done", ["--item", "one"]),
			cli(root, ["create-subject", "--semester", "2026-2027/winter", "--code", "OTHER", "--title", "Other"]),
		]) {
			failure(output);
			expect(output.stderr).toContain("IZP.toml: code must match IZP");
		}
		expect(read(manifest)).toBe(wrong);
	});

	it("refuses_symlink_escape_for_root_descendants", () => {
		const root = workspace();
		const outside = workspace();
		fs.symlinkSync(outside.path, root.join("2026-2027"));
		failure(cli(root, ["create-subject", "--semester", "2026-2027/winter", "--code", "IZP", "--title", "Intro"]));
		expect(fs.readdirSync(outside.path).length).toBe(0);
	});

	it("existing_subject_directory_is_not_reused", () => {
		const root = workspace();
		const subject = root.join("2026-2027/winter/IZP-Intro");
		fs.mkdirSync(subject, { recursive: true });
		fs.writeFileSync(`${subject}/notes.md`, "student notes");
		const output = cli(root, ["create-subject", "--semester", "2026-2027/winter", "--code", "IZP", "--title", "Intro"]);
		failure(output);
		expect(read(`${subject}/notes.md`)).toBe("student notes");
		expect(fs.existsSync(`${subject}/IZP.toml`)).toBe(false);
	});

	it("manual_items_survive_restart_and_note_collision_preserves_bytes", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		const section = manualCommand(root, "add-section", ["--title", "Week One"]);
		success(section);
		const sectionId = section.stdout.trim();
		expect(manualCommand(root, "list-sections", []).stdout).toContain(sectionId);
		const note = manualCommand(root, "add", ["--section", sectionId, "--kind", "note", "--title", "Read Me"]);
		success(note);
		const task = manualCommand(root, "add", ["--section", sectionId, "--kind", "task", "--title", "Practice"]);
		success(task);
		const text = read(manifest);
		expect(text, text).toContain('path = "read-me.md"');
		expect(text, text).toContain('title = "Practice"');
		const listed = manualCommand(root, "list-items", []);
		const output = listed.stdout;
		expect(listed.status).toBe(0);
		expect(output, output).toContain("Read Me");
		expect(output, output).toContain("Practice");
		expect(output, output).toContain("FILELESS");
		expect(output, output).toContain(sectionId);
		const originalNote = readBytes(`${dir}/read-me.md`);
		const originalManifest = readBytes(manifest);
		failure(manualCommand(root, "add", ["--section", sectionId, "--kind", "note", "--title", "Read Me"]));
		expect(readBytes(`${dir}/read-me.md`)).toEqual(originalNote);
		expect(readBytes(manifest)).toEqual(originalManifest);
		const bad = manualCommand(root, "add", ["--section", "missing", "--kind", "note", "--title", "Other"]);
		failure(bad);
		expect(fs.existsSync(`${dir}/other.md`)).toBe(false);
	});

	it("manual_items_require_explicit_registration_and_keep_missing_records", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const section = manualCommand(root, "add-section", ["--title", "Week One"]);
		success(section);
		fs.mkdirSync(`${dir}/extras`);
		fs.writeFileSync(`${dir}/extras/own.md`, "mine");
		const manifest = `${dir}/IZP.toml`;
		const before = readBytes(manifest);
		const listed = manualCommand(root, "list-items", []);
		const listedText = listed.stdout;
		expect(listedText).toContain("UNTRACKED extras/own.md");
		expect(listedText).not.toContain("UNTRACKED IZP.toml");
		expect(readBytes(manifest)).toEqual(before);
		const registered = manualCommand(root, "register", ["--section", "week-one", "--path", "extras/own.md", "--title", "Own"]);
		success(registered);
		let text = manualCommand(root, "list-items", []).stdout;
		expect(text, text).toContain("TRACKED");
		expect(text, text).not.toContain("UNTRACKED extras/own.md");
		let edited = read(manifest);
		edited += "rating = 8 # keep\n";
		fs.writeFileSync(manifest, edited);
		fs.rmSync(`${dir}/extras/own.md`);
		text = manualCommand(root, "list-items", []).stdout;
		expect(text, text).toContain("MISSING");
		expect(text, text).toContain("Own");
		expect(read(manifest)).toContain("rating = 8 # keep");
	});

	it("register_nested_file_with_manifest_name_but_not_root_manifest", () => {
		const root = workspace();
		const dir = manualSubject(root);
		success(manualCommand(root, "add-section", ["--title", "Week One"]));
		fs.mkdirSync(`${dir}/extras`);
		fs.writeFileSync(`${dir}/extras/IZP.toml`, "my notes");
		const nested = manualCommand(root, "register", ["--section", "week-one", "--path", "extras/IZP.toml", "--title", "Notes"]);
		success(nested);
		const manifest = `${dir}/IZP.toml`;
		const before = readBytes(manifest);
		const rootFile = manualCommand(root, "register", ["--section", "week-one", "--path", "IZP.toml", "--title", "Bad"]);
		failure(rootFile);
		expect(rootFile.stderr).toContain("cannot register subject manifest");
		expect(readBytes(manifest)).toEqual(before);
		expect(manualCommand(root, "list-items", []).stdout).toContain("Notes TRACKED");
	});

	it("manual_items_detect_hand_edited_missing_and_malicious_paths_without_writes", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		const fixture =
			"code = 'IZP'\ntitle = 'Intro'\n[[sections]]\nid = 'intro'\ntitle = 'Intro'\n[[items]]\nid = 'manual-custom'\nsection = 'intro'\nkind = 'note'\ntitle = 'Gone'\npath = 'gone.md'\nrating = 9\ndone = true\n[[items]]\nid = 'manual-task'\nsection = 'intro'\nkind = 'task'\ntitle = 'No attachment'\ndone = false\n";
		fs.writeFileSync(manifest, fixture);
		const output = manualCommand(root, "list-items", []);
		const text = output.stdout;
		expect(output.status, text).toBe(0);
		expect(text, text).toContain("manual-custom intro note Gone MISSING");
		expect(text, text).toContain("manual-task intro task No attachment FILELESS");
		const refreshed = read(manifest);
		expect(refreshed).toContain('progress = "[##########] 100%"');
		expect(refreshed).toContain("unrated = 1");
		expect(refreshed).toContain("rating = 9\ndone = true");
		success(manualCommand(root, "list-items", []));
		expect(read(manifest)).toBe(refreshed);
		const malicious = fixture.replaceAll("gone.md", "../outside.md");
		fs.writeFileSync(manifest, malicious);
		failure(manualCommand(root, "list-items", []));
		expect(read(manifest)).toBe(malicious);
	});

	it("rejects_escaping_path", () => {
		const root = workspace();
		const dir = manualSubject(root);
		success(manualCommand(root, "add-section", ["--title", "Week One"]));
		const manifest = `${dir}/IZP.toml`;
		const original = readBytes(manifest);
		for (const path of ["../elsewhere", "/etc/passwd", "extras/../../oops"]) {
			const output = manualCommand(root, "register", ["--section", "week-one", "--path", path, "--title", "Bad"]);
			failure(output, path);
			expect(output.stderr).not.toContain("unknown command");
			expect(readBytes(manifest)).toEqual(original);
		}
		// Rust: #[cfg(unix)] block
		fs.symlinkSync("/etc/passwd", `${dir}/outside.md`);
		let output = manualCommand(root, "register", ["--section", "week-one", "--path", "outside.md", "--title", "Bad"]);
		failure(output);
		expect(readBytes(manifest)).toEqual(original);
		output = manualCommand(root, "list-items", []);
		expect(output.stdout).not.toContain("UNTRACKED outside.md");
	});

	it("rating_cli_bounds_and_disk_values_across_processes", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		fs.writeFileSync(
			manifest,
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'custom'\ntitle = 'Study'\nkind = 'task'\nsection = 'week'\ndone = false\n",
		);
		for (const rating of ["0", "11", "-1", "1.5", "none"]) {
			const before = readBytes(manifest);
			const output = manualCommand(root, "rate", ["--item", "custom", "--rating", rating]);
			failure(output, rating);
			expect(readBytes(manifest)).toEqual(before);
		}
		for (const rating of ["1", "10"]) {
			const output = manualCommand(root, "rate", ["--item", "custom", "--rating", rating]);
			success(output);
			expect(read(manifest)).toContain(`rating = ${rating}`);
		}
		const listed = manualCommand(root, "list-items", []);
		expect(listed.stdout).toContain("rating=10");
		let edited = read(manifest).replaceAll("rating = 10", "rating = 0");
		fs.writeFileSync(manifest, edited);
		expect(manualCommand(root, "list-items", []).stdout).toContain("rating=0");
		edited = read(manifest).replaceAll("rating = 0", "rating = 11");
		fs.writeFileSync(manifest, edited);
		expect(manualCommand(root, "list-items", []).stdout).toContain("rating=11");
	});

	it("completion_toggles_after_restart_and_keeps_external_edits_and_missing_link", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		const fixture =
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'custom'\nsection = 'week'\nkind = 'note'\ntitle = 'Gone'\npath = 'gone.md'\nrating = 11 # keep\ndone = false # my status\n";
		fs.writeFileSync(manifest, fixture);
		for (const [before, after] of [
			[false, true],
			[true, false],
		] as const) {
			const output = manualCommand(root, "done", ["--item", "custom"]);
			success(output);
			const text = read(manifest);
			expect(text, text).toContain(`done = ${after} # my status`);
			expect(text).toContain("rating = 11 # keep");
			expect(text).not.toContain(`done = ${before} # my status`);
			if (after) {
				fs.writeFileSync(manifest, text.replaceAll("title = 'Gone'", "title = 'New title'\nprivate = 'mine'"));
			}
		}
		const listed = manualCommand(root, "list-items", []);
		const text = listed.stdout;
		expect(text, text).toContain("New title MISSING rating=11 done=false");
		expect(read(manifest)).toContain("private = 'mine'");
	});

	it("completion_rejects_invalid_manifest_and_unknown_item_without_writes", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		const fixture = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\ndone = false\n";
		fs.writeFileSync(manifest, fixture);
		failure(manualCommand(root, "done", ["--item", "missing"]));
		expect(read(manifest)).toBe(fixture);
		const malformed = "code = 'IZP'\ntitle = [\n";
		fs.writeFileSync(manifest, malformed);
		const result = manualCommand(root, "done", ["--item", "one"]);
		const error = result.stderr;
		expect(result.status, error).not.toBe(0);
		expect(error, error).toContain("IZP.toml");
		expect(error, error).toContain("line");
		expect(error, error).toContain("column");
		expect(read(manifest)).toBe(malformed);
	});

	it("add_subtask_converts_hand_edited_empty_array_without_losing_parent_state", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		const edited =
			"# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\nrating = 6 # my weight\ndone = true # my status\nprivate = 'mine'\nsubtasks = [] # planned work\n";
		fs.writeFileSync(manifest, edited);

		const added = manualCommand(root, "add-subtask", ["--section", "week", "--item", "Project", "--title", "Read"]);
		success(added);
		const saved = read(manifest);
		expect(saved, saved).toContain("# student");
		expect(saved, saved).toContain("private = 'mine'");
		expect(saved, saved).toContain("[[items.subtasks]] # planned work");
		expect(saved, saved).toContain("rating = 6 # my weight");
		expect(saved, saved).toContain("done = false # my status");
		const doc = parseToml(saved);
		const parent = doc.items[0];
		expect(parent.rating).toBe(6);
		expect(parent.done).toBe(false);
		const child = parent.subtasks[0];
		expect(child.title).toBe("Read");
		expect(child.rating).toBe(6);
		expect(child.done).toBe(false);
		const listed = manualCommand(root, "list-items", []);
		success(listed);
		expect(listed.stdout).toContain("Project/Read");
		expect(read(manifest)).toBe(saved);
	});

	it("subtask_happy_path_survives_restart_and_preserves_hand_edits", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		success(manualCommand(root, "add-section", ["--title", "Week One"]));
		success(manualCommand(root, "add-section", ["--title", "Week Two"]));
		success(manualCommand(root, "add", ["--section", "week-one", "--kind", "task", "--title", "Project"]));
		success(manualCommand(root, "rate", ["--item", "manual-1", "--rating", "6"]));
		success(manualCommand(root, "done", ["--item", "manual-1"]));
		const edited = read(manifest).replaceAll("rating = 6", "rating = 6 # my weight\nprivate = 'mine'");
		fs.writeFileSync(manifest, edited);

		const first = manualCommand(root, "add-subtask", ["--section", "week-one", "--item", "Project", "--title", "Read"]);
		success(first);
		const text = read(manifest);
		expect(text, text).toContain("[[items.subtasks]]");
		expect(text, text).toContain("rating = 6 # my weight");
		expect(text, text).toContain("private = 'mine'");
		let doc = parseToml(text);
		const parent = doc.items[0];
		expect(parent.done).toBe(false);
		expect(parent.rating).toBe(6);
		expect(parent.subtasks[0].rating).toBe(6);

		for (const [item, title, rating] of [
			["Project/Read", "Chapter", "3"],
			["Project/Read/Chapter", "Exercise", undefined],
		] as const) {
			const args = ["--section", "week-one", "--item", item, "--title", title];
			if (rating !== undefined) args.push("--rating", rating);
			const result = manualCommand(root, "add-subtask", args);
			success(result);
		}
		const listed = manualCommand(root, "list-items", []);
		const output = listed.stdout;
		expect(listed.status).toBe(0);
		expect(output, output).toContain("Project/Read");
		expect(output, output).toContain("Project/Read/Chapter/Exercise");
		doc = parseToml(read(manifest));
		const readItem = doc.items[0].subtasks[0];
		const chapter = readItem.subtasks[0];
		expect(chapter.rating).toBe(3);
		expect(chapter.subtasks[0].rating).toBe(3);
		expect(readItem.rating).toBe(6);

		const before = readBytes(manifest);
		const duplicate = manualCommand(root, "add-subtask", ["--section", "week-one", "--item", "Project", "--title", "Read"]);
		failure(duplicate);
		expect(readBytes(manifest)).toEqual(before);
		for (const [section, target, rating] of [
			["week-two", "Project", "2"],
			["week-one", "Project/No such child", "2"],
			["week-one", "Project", "0"],
			["week-one", "Project", "11"],
		] as const) {
			const rejected = manualCommand(root, "add-subtask", [
				"--section",
				section,
				"--item",
				target,
				"--title",
				"No write",
				"--rating",
				rating,
			]);
			failure(rejected, `${section} ${target} ${rating}`);
			expect(readBytes(manifest)).toEqual(before);
		}
		success(manualCommand(root, "add-subtask", ["--section", "week-one", "--item", "Project/Read/Chapter", "--title", "Read"]));
		success(manualCommand(root, "add", ["--section", "week-two", "--kind", "task", "--title", "Project"]));
		success(manualCommand(root, "add-subtask", ["--section", "week-two", "--item", "Project", "--title", "Read"]));
		const shellOutput = shell(root, "2026-2027/winter\nlist-items --subject IZP\nexit\n");
		success(shellOutput);
		expect(shellOutput.stdout).toContain("Project/Read/Chapter/Exercise");
	});

	it("subtask_happy_path_rejects_top_level_duplicates_before_file_creation", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		success(manualCommand(root, "add-section", ["--title", "Week One"]));
		const first = manualCommand(root, "add", ["--section", "week-one", "--kind", "note", "--title", "Read"]);
		success(first);
		const note = `${dir}/read.md`;
		const noteBytes = readBytes(note);
		const before = readBytes(manifest);
		let duplicate = manualCommand(root, "add", ["--section", "week-one", "--kind", "task", "--title", "Read"]);
		failure(duplicate);
		expect(readBytes(manifest)).toEqual(before);
		duplicate = manualCommand(root, "add", ["--section", "week-one", "--kind", "note", "--title", "Read"]);
		failure(duplicate);
		expect(readBytes(note)).toEqual(noteBytes);
		expect(readBytes(manifest)).toEqual(before);
		fs.writeFileSync(`${dir}/other.md`, "existing");
		duplicate = manualCommand(root, "register", ["--section", "week-one", "--path", "other.md", "--title", "Read"]);
		failure(duplicate);
		expect(readBytes(manifest)).toEqual(before);
		expect(read(`${dir}/other.md`)).toBe("existing");
	});

	it("subtask_happy_path_inherits_hand_edited_zero_but_not_explicit_rating", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		success(manualCommand(root, "add-section", ["--title", "Week One"]));
		success(manualCommand(root, "add", ["--section", "week-one", "--kind", "task", "--title", "Zero"]));
		success(manualCommand(root, "add", ["--section", "week-one", "--kind", "task", "--title", "Rated"]));
		const edited = read(manifest).replaceAll("done = false", "rating = 0 # zero\ndone = false");
		fs.writeFileSync(manifest, edited);
		success(manualCommand(root, "add-subtask", ["--section", "week-one", "--item", "Zero", "--title", "Child"]));
		success(manualCommand(root, "add-subtask", ["--section", "week-one", "--item", "Rated", "--title", "Child", "--rating", "7"]));
		const doc = parseToml(read(manifest));
		const items = doc.items;
		for (const [index, expected] of [
			[0, 0],
			[1, 7],
		] as const) {
			expect(items[index].subtasks[0].rating).toBe(expected);
		}
		expect(items[1].rating).toBe(0);
		expect(read(manifest)).toContain("rating = 0 # zero");
	});

	it("root_id_title_collision_rejects_mutations_but_legacy_id_and_number_work", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		const text =
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'manual-1'\nsection = 'week'\nkind = 'task'\ntitle = 'Alpha'\ndone = false\n[[items]]\nid = 'manual-2'\nsection = 'week'\nkind = 'task'\ntitle = 'manual-1'\ndone = false\n[[items]]\nid = 'legacy-id'\nsection = 'week'\nkind = 'task'\ntitle = 'Other'\ndone = false\n";
		fs.writeFileSync(manifest, text);
		for (const [command, extra] of [
			["done", ["--section", "week", "--item", "manual-1"]],
			["rate", ["--section", "week", "--item", "manual-1", "--rating", "7"]],
			["add-subtask", ["--section", "week", "--item", "manual-1", "--title", "Read"]],
		] as const) {
			const result = manualCommand(root, command, extra);
			failure(result, command);
			expect(result.stderr).toContain("numeric path");
			expect(readBytes(manifest)).toEqual(bytesOf(text));
		}
		success(manualCommand(root, "done", ["--section", "week", "--item", "2"]));
		success(manualCommand(root, "done", ["--section", "week", "--item", "legacy-id"]));
		const doc = parseToml(read(manifest));
		const items = doc.items;
		expect(items[0].done).toBe(false);
		expect(items[1].done).toBe(true);
		expect(items[2].done).toBe(true);
	});

	it("numeric_looking_titles_use_title_paths_and_digit_collision_rejects", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		const text =
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\nsection = 'week'\nkind = 'task'\ntitle = '1'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\ndone = false\n[[items]]\nid = 'two'\nsection = 'week'\nkind = 'task'\ntitle = '1.2 Notes'\ndone = false\n[[items]]\nid = 'three'\nsection = 'week'\nkind = 'task'\ntitle = '2'\ndone = false\n";
		fs.writeFileSync(manifest, text);
		for (const [command, extra] of [
			["done", ["--section", "week", "--item", "2"]],
			["rate", ["--section", "week", "--item", "2", "--rating", "4"]],
		] as const) {
			const result = manualCommand(root, command, extra);
			failure(result, command);
			expect(result.stderr).toContain("ambiguous");
			expect(readBytes(manifest)).toEqual(bytesOf(text));
		}
		success(manualCommand(root, "done", ["--section", "week", "--item", "1/Read"]));
		success(manualCommand(root, "rate", ["--section", "week", "--item", "1.2 Notes", "--rating", "6"]));
		success(manualCommand(root, "done", ["--section", "week", "--item", "3"]));
		const doc = parseToml(read(manifest));
		const items = doc.items;
		expect(items[0].subtasks[0].done).toBe(true);
		expect(items[1].rating).toBe(6);
		expect(items[1].done).toBe(false);
		expect(items[2].done).toBe(true);
	});

	it("subtask_selectors_numbered_and_title_paths_are_section_local", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		fs.writeFileSync(manifest, SELECTOR_TREE);
		const listing = manualCommand(root, "list-items", []);
		const display = listing.stdout;
		expect(listing.status, display).toBe(0);
		expect(display, display).toContain("1.2.1");
		expect(display.split(/\r?\n/).filter((line) => line.startsWith("  1.1 ")).length, display).toBe(2);
		const before = readBytes(manifest);
		const missingSection = manualCommand(root, "done", ["--item", "1.2.1"]);
		failure(missingSection);
		expect(readBytes(manifest)).toEqual(before);
		const ambiguous = manualCommand(root, "done", ["--item", "Project/Research/Read"]);
		failure(ambiguous);
		expect(ambiguous.stderr).toContain("--section");
		expect(readBytes(manifest)).toEqual(before);
		const rated = manualCommand(root, "rate", ["--section", "week-two", "--item", "1.1.1", "--rating", "7"]);
		success(rated);
		const done = manualCommand(root, "done", ["--section", "week-one", "--item", "Project/Research/Read"]);
		success(done);
		const doc = parseToml(read(manifest));
		const items = doc.items;
		const readOf = (rootIndex: number, child: number): any => items[rootIndex].subtasks[child].subtasks[0];
		expect(readOf(0, 1).done).toBe(true);
		expect(readOf(1, 0).done).toBe(false);
		expect(readOf(1, 0).rating).toBe(7);
		const next = manualCommand(root, "done", ["--section", "week-two", "--item", "1.1.1"]);
		success(next);
		const added = manualCommand(root, "add-subtask", ["--section", "week-two", "--item", "1.1", "--title", "Review"]);
		success(added);
		expect(read(manifest)).toContain('title = "Review"');
	});

	it("subtask_selectors_parent_override_rolls_up_and_reopens_without_changing_leaves", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		fs.writeFileSync(manifest, SELECTOR_TREE);
		const done = manualCommand(root, "done", ["--section", "week-one", "--item", "1.2"]);
		success(done);
		let listing = manualCommand(root, "list-items", []).stdout;
		expect(listing, listing).toContain("Project");
		expect(listing, listing).toContain("state=done");
		expect(listing, listing).toContain("Read FILELESS rating=unrated done=false");
		const text = read(manifest);
		expect(text, text).toContain("done_override = true");
		expect(text, text).toContain("done = false # child note");
		const reopened = manualCommand(root, "done", ["--section", "week-one", "--item", "Project/Research"]);
		success(reopened, reopened.stdout);
		listing = manualCommand(root, "list-items", []).stdout;
		expect(listing, listing).toContain("state=working");
		expect(read(manifest)).not.toContain("done_override = true");
		const sibling = manualCommand(root, "done", ["--section", "week-one", "--item", "1.1"]);
		success(sibling, sibling.stdout);
		listing = manualCommand(root, "list-items", []).stdout;
		expect(listing, listing).toContain("state=not done");
		expect(read(manifest)).toContain("done = false # child note");
	});

	it("derived_done_parent_cannot_claim_reopened_without_reopening_child", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		const text =
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'parent'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\ndone = false # derived\n[[items.subtasks]]\ntitle = 'Read'\nrating = 4\ndone = true # child\n";
		fs.writeFileSync(manifest, text);
		for (let i = 0; i < 2; i++) {
			const result = manualCommand(root, "done", ["--section", "week", "--item", "Project"]);
			failure(result, result.stdout);
			expect(result.stderr).toContain("reopen a child");
			expect(readBytes(manifest)).toEqual(bytesOf(text));
		}
		success(manualCommand(root, "done", ["--section", "week", "--item", "Project/Read"]));
		const listed = manualCommand(root, "list-items", []);
		expect(listed.stdout).toContain("state=not done");
	});

	it("subtask_selectors_unique_full_title_path_needs_no_section", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		const text = SELECTOR_TREE.replace("title = 'Research'", "title = 'Practice'");
		fs.writeFileSync(manifest, text);
		const result = manualCommand(root, "done", ["--item", "Project/Practice/Read"]);
		success(result);
		const saved = read(manifest);
		expect(saved).toContain("title = 'Practice'\ndone = false # research note");
		expect(saved).toContain("title = 'Read'\ndone = true # child note");
	});

	it("subtask_selectors_legacy_parent_and_slash_title_preserve_comments_and_fail_safely", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		const text = SELECTOR_TREE.replaceAll("done = false # parent note", "done = true # parent note\ndone_override = true # override note").replaceAll(
			"title = 'Finished'",
			"title = 'Read/Write'",
		);
		fs.writeFileSync(manifest, text);
		const before = readBytes(manifest);
		const failed = manualCommand(root, "done", ["--section", "week-one", "--item", "Project/Read/Write"]);
		failure(failed);
		expect(failed.stderr).toContain("numeric");
		expect(readBytes(manifest)).toEqual(before);
		const off = manualCommand(root, "done", ["--section", "week-one", "--item", "1"]);
		success(off);
		const saved = read(manifest);
		expect(saved, saved).toContain("done = false # parent note");
		expect(saved, saved).toContain("done_override = false # override note");
		expect(saved, saved).toContain("done = false # child note");
		const listing = manualCommand(root, "list-items", []).stdout;
		expect(listing, listing).toContain("state=working");
		const slash = manualCommand(root, "done", ["--section", "week-one", "--item", "1.1"]);
		success(slash);
		const duplicate = saved.replaceAll("title = 'Research'", "title = 'Read/Write'");
		fs.writeFileSync(manifest, duplicate);
		const failed2 = manualCommand(root, "rate", ["--section", "week-one", "--item", "1.1", "--rating", "3"]);
		failure(failed2);
		expect(readBytes(manifest)).toEqual(bytesOf(duplicate));
	});

	it("weighted_progress_rates_and_completes_leaves_in_cli_and_toml", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		fs.writeFileSync(manifest, PROGRESS_TREE);
		const listed = manualCommand(root, "list-items", []);
		const out = listed.stdout;
		expect(listed.status, listed.stderr).toBe(0);
		expect(out, out).toContain("[####      ] 40% rated 4/10; unrated 1");
		expect(out, out).toContain("Research");
		expect(out, out).toContain("[          ] 0%");
		let saved = read(manifest);
		expect(saved, saved).toContain('progress = "[####      ] 40%"');
		expect(saved, saved).toContain("unrated = 1");
		expect(saved).toContain("rating = 99 # inactive parent");
		expect(saved).toContain("done = false # keep child");

		const rated = manualCommand(root, "rate", ["--section", "week", "--item", "Project/Research/Unrated", "--rating", "2"]);
		success(rated);
		expect(rated.stdout).toContain("[###       ] 33% rated 4/12; unrated 0");
		const done = manualCommand(root, "done", ["--section", "week", "--item", "Project/Research/Read"]);
		success(done);
		expect(done.stdout).toContain("[########  ] 83% rated 10/12; unrated 0");
		saved = read(manifest);
		expect(saved, saved).toContain('progress = "[########  ] 83%"');
	});

	it("weighted_progress_intermediate_override_and_reopen_keep_child_states", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		fs.writeFileSync(manifest, PROGRESS_TREE);
		const done = manualCommand(root, "done", ["--section", "week", "--item", "Project/Research"]);
		expect(done.status).toBe(0);
		const out = done.stdout;
		expect(out, out).toContain("[##########] 100% rated 10/10; unrated 1");
		let saved = read(manifest);
		expect(saved, saved).toContain("done = false # keep child");
		expect(saved, saved).toContain("done_override = true");
		const reopened = manualCommand(root, "done", ["--section", "week", "--item", "Project/Research"]);
		expect(reopened.status).toBe(0);
		expect(reopened.stdout).toContain("[####      ] 40% rated 4/10; unrated 1");
		saved = read(manifest);
		expect(saved).toContain("done = false # keep child");
		expect(saved).not.toContain("done_override = true");
	});

	it("not_rated_and_zero_weight_are_distinct_on_disk_and_cli", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		const empty = manualCommand(root, "list-items", []);
		expect(empty.stdout).toContain("[          ] not rated rated 0/0; unrated 0");
		expect(read(manifest)).toContain('progress = "[          ] not rated"');
		fs.writeFileSync(
			manifest,
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'parent'\ntitle = 'Parent'\nsection = 'week'\nkind = 'task'\nrating = 11\ndone = false\n[[items.subtasks]]\ntitle = 'No rating'\ndone = false\n",
		);
		let listed = manualCommand(root, "list-items", []);
		expect(listed.stdout).toContain("[          ] not rated rated 0/0; unrated 1");
		expect(read(manifest)).toContain("unrated = 1");
		fs.writeFileSync(
			manifest,
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'zero'\nsection = 'week'\nkind = 'task'\ntitle = 'Zero'\nrating = 0\ndone = true\n",
		);
		listed = manualCommand(root, "list-items", []);
		expect(listed.stdout).toContain("[          ] 0% (zero rated weight) rated 0/0; unrated 0");
		expect(read(manifest)).toContain('progress = "[          ] 0% (zero rated weight)"');
	});

	it("weighted_progress_hand_rated_eleven_and_subject_listing_do_not_write_on_scan", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		const text =
			"code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'hand'\nsection = 'week'\nkind = 'task'\ntitle = 'Hand'\nrating = 11 # my estimate\ndone = true\n[[items]]\nid = 'unrated'\nsection = 'week'\nkind = 'task'\ntitle = 'Unrated'\ndone = false\n";
		fs.writeFileSync(manifest, text);
		const subjects = cli(root, ["list-subjects", "--semester", "2026-2027/winter"]);
		success(subjects);
		expect(subjects.stdout).toContain("[##########] 100% rated 11/11; unrated 1");
		expect(read(manifest)).toBe(text);
		const listed = manualCommand(root, "list-items", []);
		success(listed);
		expect(listed.stdout).toContain("[##########] 100% rated 11/11; unrated 1");
		const saved = read(manifest);
		expect(saved).toContain("rating = 11 # my estimate");
		expect(saved).toContain("unrated = 1");
	});

	it("removing_last_child_refreshes_leaf_without_touching_other_subject", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		success(cli(root, ["create-subject", "--semester", "2026-2027/winter", "--code", "IFJ", "--title", "Languages"]));
		const neighbor = root.join("2026-2027/winter/IFJ-Languages/IFJ.toml");
		const neighborBytes = readBytes(neighbor);
		for (const subtasks of ["", "subtasks = [] # empty children\n"]) {
			const handEdit = `# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\nrating = 5 # own rating\ndone = false # reopened\nprivate = 'keep' # note\nprogress = '[##########] 100%' # stale bar\n${subtasks}`;
			fs.writeFileSync(manifest, handEdit);
			const listed = manualCommand(root, "list-items", []);
			success(listed);
			const out = listed.stdout;
			expect(out, out).toContain("Project FILELESS rating=5 done=false state=not done number=1");
			expect(out, out).not.toContain("number=1 progress=");
			expect(out, out).toContain("rated 0/5; unrated 0");
			const saved = read(manifest);
			expect(saved, saved).not.toContain("stale bar");
			expect(saved, saved).toContain("rating = 5 # own rating\ndone = false # reopened\nprivate = 'keep' # note");
			expect(saved, saved).toContain(subtasks);
			expect(readBytes(neighbor)).toEqual(neighborBytes);
			success(manualCommand(root, "list-items", []));
			expect(read(manifest)).toBe(saved);
		}
	});

	it("weighted_refresh_selected_read_updates_stale_bars_and_keeps_neighbor_bytes", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		const other = cli(root, ["create-subject", "--semester", "2026-2027/winter", "--code", "IFJ", "--title", "Languages"]);
		success(other);
		const neighbor = root.join("2026-2027/winter/IFJ-Languages/IFJ.toml");
		const untouched = readBytes(neighbor);
		const handEdit = REFRESH_TREE.replaceAll("rating = 4 # student estimate", "rating = 8 # student estimate").replaceAll(
			"done = false # hand state",
			"done = true # hand state",
		);
		fs.writeFileSync(manifest, handEdit);
		const subjects = cli(root, ["list-subjects", "--semester", "2026-2027/winter"]);
		success(subjects);
		expect(subjects.stdout).toContain("rated 8/8; unrated 1");
		expect(readBytes(manifest)).toEqual(bytesOf(handEdit));
		expect(readBytes(neighbor)).toEqual(untouched);
		const listed = manualCommand(root, "list-items", []);
		success(listed);
		expect(listed.stdout).toContain("[##########] 100% rated 8/8; unrated 1");
		const expected = handEdit.replaceAll("'[          ] not rated'", '"[##########] 100%"').replaceAll("unrated = 9 # coverage", "unrated = 1 # coverage");
		expect(readBytes(manifest)).toEqual(bytesOf(expected));
		expect(readBytes(neighbor)).toEqual(untouched);
		success(manualCommand(root, "list-items", []));
		expect(readBytes(manifest)).toEqual(bytesOf(expected));
	});

	it("weighted_refresh_rejects_invalid_nested_paths_and_sections_before_write", () => {
		const root = workspace();
		const manifest = `${manualSubject(root)}/IZP.toml`;
		for (const [bad, command] of [
			[REFRESH_TREE.replaceAll("private = 'child note'", "path = '../outside.md' # unsafe\nprivate = 'child note'"), "list-items"],
			[REFRESH_TREE.replaceAll("id = 'week'", "id = 42 # bad section"), "list-sections"],
		] as const) {
			fs.writeFileSync(manifest, bad);
			const result = manualCommand(root, command, []);
			failure(result, `${command} should reject invalid input`);
			expect(readBytes(manifest)).toEqual(bytesOf(bad));
		}
	});

	it("weighted_refresh_each_selected_command_combines_mutation_with_derived_bars", () => {
		const root = workspace();
		const dir = manualSubject(root);
		const manifest = `${dir}/IZP.toml`;
		fs.writeFileSync(`${dir}/own.md`, "personal notes");
		const cases: [string, string[]][] = [
			["list-sections", []],
			["add-section", ["--title", "Extra"]],
			["add", ["--section", "week", "--kind", "task", "--title", "Extra task"]],
			["register", ["--section", "week", "--path", "own.md", "--title", "Own"]],
			["rate", ["--section", "week", "--item", "Project/Research/Read", "--rating", "7"]],
			["done", ["--section", "week", "--item", "Project/Research/Read"]],
		];
		for (const [command, flags] of cases) {
			fs.writeFileSync(manifest, REFRESH_TREE);
			const result = manualCommand(root, command, flags);
			expect(result.status, `${command}: ${result.stderr}`).toBe(0);
			const doc = read(manifest);
			expect(doc, `${command}: ${doc}`).not.toContain("progress = '[          ] not rated'");
			expect(doc).toContain("rating = 0 # rated zero");
			expect(doc).toContain("private = 'child note'");
		}
	});
});
