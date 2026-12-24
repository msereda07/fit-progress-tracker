// End-to-end checks of `run()` for differences found against the Rust CLI; expected strings were taken from it.

import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StdinLines } from "../src/io";
import { run } from "../src/main";

const SEM = "2026-2027/winter";
const dirs: string[] = [];

afterEach(() => {
	vi.restoreAllMocks();
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
	const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "fpt-run-"));
	dirs.push(dir);
	return dir;
}

/** Runs the CLI in text mode and captures what it wrote. */
async function cli(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
	const captured = { out: "", err: "" };
	const sink = (key: "out" | "err") => (chunk: unknown, callback?: unknown): boolean => {
		captured[key] += String(chunk);
		if (typeof callback === "function") callback();
		return true;
	};
	vi.spyOn(process.stdout, "write").mockImplementation(sink("out") as never);
	vi.spyOn(process.stderr, "write").mockImplementation(sink("err") as never);
	const code = await run(argv);
	return { code, ...captured };
}

async function subject(root: string): Promise<void> {
	expect((await cli("--root", root, "create-subject", "--semester", SEM, "--code", "IAL", "--title", "Algo")).code).toBe(0);
	expect((await cli("--root", root, "add-section", "--semester", SEM, "--subject", "IAL", "--title", "Sec")).code).toBe(0);
}

describe("--semester is validated before --subject is required", () => {
	it("should_report_the_bad_semester_for_every_selected_manifest_command", async () => {
		const root = tmp();
		for (const command of ["list-items", "list-sections", "project-notes", "links", "import-links", "add-section"]) {
			const result = await cli("--root", root, command, "--semester", "bad");
			expect(result.err, command).toBe("semester must be YYYY-YYYY/winter or YYYY-YYYY/summer\n");
			expect(result.code).toBe(1);
		}
	});

	it("should_still_require_semester_first_and_then_subject", async () => {
		const root = tmp();
		expect((await cli("--root", root, "list-items")).err).toBe("missing --semester\n");
		expect((await cli("--root", root, "list-items", "--semester", SEM)).err).toBe("missing --subject\n");
	});
});

describe("nextcloud commands", () => {
	/** Runs a command with `line` as its stdin. */
	async function withStdin(line: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
		const stdin = new PassThrough();
		stdin.end(line);
		vi.spyOn(process, "stdin", "get").mockReturnValue(stdin as never);
		return cli(...argv);
	}
	const sync = (root: string) => ["--root", root, "--json", "--session-stdin", "nextcloud-sync", "--semester", SEM, "--subject", "IAL"];

	it("should_take_the_link_only_from_stdin_and_never_repeat_it", async () => {
		const root = tmp();
		await subject(root);
		for (const share of ["https://evil.example/s/s3cretToken", "https://nextcloud.fit.vutbr.cz/f/s3cretToken", 5]) {
			const result = await withStdin(`${JSON.stringify({ v: 1, share })}\n`, ...sync(root));
			expect(JSON.parse(result.out).error).toEqual({ code: "failed", message: "nextcloud: link-invalid" });
			expect(result.out + result.err).not.toContain("s3cretToken");
		}
		const link = "https://nextcloud.fit.vutbr.cz/s/s3cretToken";
		const odd = await withStdin(`${JSON.stringify({ v: 1, share: link, skip: "1_lectures" })}\n`, ...sync(root));
		expect(JSON.parse(odd.out).error.message).toBe("--session-stdin: invalid nextcloud options");
		const unknown = await withStdin(`${JSON.stringify({ v: 1, share: link, upload: [] })}\n`, ...sync(root));
		expect(JSON.parse(unknown.out).error.message).toBe("--session-stdin: unknown payload key");
		expect((await cli("--root", root, "nextcloud-sync", "--semester", SEM, "--subject", "IAL")).err).toBe("--session-stdin is required for nextcloud-sync\n");
		expect((await cli("--root", root, "nextcloud-sync", "--semester", SEM, "--subject", "IAL", "--share", link)).err).toBe("unknown option\n");
		expect((await cli("--root", root, "nextcloud-sync", "--semester", SEM, "--subject", "IAL/Nextcloud")).err).toBe("code must be uppercase ASCII letters and digits\n");
	});
});

describe("I/O error text", () => {
	it("should_print_rust_errno_text_for_register_and_add", async () => {
		const root = tmp();
		await subject(root);
		const dir = nodePath.join(root, "2026-2027/winter/IAL-Algo");
		const register = await cli("--root", root, "register", "--semester", SEM, "--subject", "IAL", "--section", "sec", "--title", "t", "--path", "nope.md");
		expect(register.err).toBe(`${dir}/nope.md: No such file or directory (os error 2)\n`);
		fs.writeFileSync(nodePath.join(dir, "foo.md"), "x");
		const add = await cli("--root", root, "add", "--semester", SEM, "--subject", "IAL", "--section", "sec", "--kind", "note", "--title", "foo");
		expect(add.err).toBe(`${dir}/foo.md: File exists (os error 17)\n`);
	});
});

describe("printed paths keep the --root spelling", () => {
	it("should_not_normalise_paths_in_text_output_and_errors", async () => {
		const base = tmp();
		for (const root of [`${base}//`, `${base}/./w`]) {
			const prefix = `${root.endsWith("/") ? root : `${root}/`}2026-2027/winter`;
			const create = (code: string) => cli("--root", root, "create-subject", "--semester", SEM, "--code", code, "--title", "Algo");
			expect((await create("AAA")).out).toBe(`${prefix}/AAA-Algo/AAA.toml\n`);
			fs.mkdirSync(nodePath.join(prefix, "IAL-Algo"), { recursive: true });
			expect((await create("IAL")).err).toBe(`subject path already exists: ${prefix}/IAL-Algo\n`);
		}
	});
});

describe("non-UTF-8 shell input", () => {
	it("should_reject_a_line_that_is_not_utf8_but_deliver_earlier_lines", async () => {
		const stream = new PassThrough();
		const lines = new StdinLines(stream);
		stream.write(Buffer.concat([Buffer.from("ok\n"), Buffer.from([0xff, 0xfe, 0x0a]), Buffer.from("tail\n")]));
		await expect(lines.next()).resolves.toBe("ok");
		await expect(lines.next()).rejects.toThrow("stream did not contain valid UTF-8");
		await expect(lines.next()).resolves.toBe("tail");
		stream.end();
		await expect(lines.next()).resolves.toBeNull();
	});

	it("should_decode_multibyte_characters_split_across_chunks", async () => {
		const stream = new PassThrough();
		const lines = new StdinLines(stream);
		const bytes = Buffer.from("Přednášky\n");
		stream.write(bytes.subarray(0, 2));
		stream.write(bytes.subarray(2));
		await expect(lines.next()).resolves.toBe("Přednášky");
	});

	it("should_fail_the_command_when_the_preference_file_is_not_utf8", async () => {
		const root = tmp();
		fs.writeFileSync(nodePath.join(root, ".fpt.toml"), Buffer.from([0x6c, 0xff, 0x0a]));
		const result = await cli("--root", root, "list-subjects");
		expect(result.err).toBe(`${root}/.fpt.toml: stream did not contain valid UTF-8\n`);
		expect(result.code).toBe(1);
	});
});
