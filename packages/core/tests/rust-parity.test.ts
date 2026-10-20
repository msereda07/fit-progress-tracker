// Differences found when the Rust CLI and the TypeScript port were run side by side (I/O error text,
// printed path spelling, non-UTF-8 input). Expected strings are Rust's std::io::Error Display and Path::join.

import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { createNote } from "../src/storage/notes";
import { semesterDir, subjectManifests } from "../src/storage/subjects";
import { INVALID_UTF8, ioError, ioMessage, lastSemester, rustJoin } from "../src/storage/workspace";
import { makeRoot, put, SEM } from "./helpers";

function errno(code: string): NodeJS.ErrnoException {
	return Object.assign(new Error(`${code}: node text, open 'x'`), { code });
}

describe("ioMessage", () => {
	it("should_print_rust_io_error_text_for_known_errno_codes", () => {
		const expected: [string, string][] = [
			["EPERM", "Operation not permitted (os error 1)"],
			["ENOENT", "No such file or directory (os error 2)"],
			["EACCES", "Permission denied (os error 13)"],
			["EEXIST", "File exists (os error 17)"],
			["EXDEV", "Invalid cross-device link (os error 18)"],
			["ENOTDIR", "Not a directory (os error 20)"],
			["EISDIR", "Is a directory (os error 21)"],
			["ENOSPC", "No space left on device (os error 28)"],
			["ENOTEMPTY", "Directory not empty (os error 39)"],
			["ELOOP", "Too many levels of symbolic links (os error 40)"],
		];
		for (const [code, text] of expected) expect(ioMessage(errno(code))).toBe(text);
	});

	it("should_keep_the_raw_message_for_other_errors", () => {
		expect(ioMessage(errno("EMFILE"))).toBe("EMFILE: node text, open 'x'");
		expect(ioMessage(new Error("boom"))).toBe("boom");
		expect(ioMessage("plain")).toBe("plain");
	});

	it("should_describe_real_fs_failures_like_rust", () => {
		const root = makeRoot();
		const missing = rustJoin(root, "nope.md");
		let caught: unknown;
		try {
			fs.statSync(missing);
		} catch (error) {
			caught = error;
		}
		expect(ioError(missing, caught).message).toBe(`${missing}: No such file or directory (os error 2)`);
		const note = put(root, "note.md", "x");
		expect(() => createNote(note, Buffer.from("# t\n"))).toThrow(`${note}: File exists (os error 17)`);
	});
});

describe("rustJoin", () => {
	it("should_never_normalise_and_add_a_separator_only_when_missing", () => {
		expect(rustJoin("./w", "a", "b")).toBe("./w/a/b");
		expect(rustJoin("w//", "a")).toBe("w//a");
		expect(rustJoin("w", "a")).toBe("w/a");
		expect(rustJoin("", "a")).toBe("a");
		expect(rustJoin("w", "/abs")).toBe("/abs");
		expect(rustJoin("w", "a//b")).toBe("w/a//b");
	});

	it("should_keep_the_root_spelling_in_printed_subject_paths", () => {
		const root = makeRoot();
		for (const spelled of [`${root}//`, `${root}/./`]) {
			put(root, `${SEM}/A-x/A.toml`, "code = 'A'\ntitle = 'x'\n");
			put(root, `${SEM}/A-x/B.toml`, "code = 'B'\ntitle = 'x'\n");
			const dir = semesterDir(spelled, SEM);
			expect(dir).toBe(`${spelled}2026-2027/winter`);
			expect(() => subjectManifests(dir)).toThrow(
				`multiple subject manifests in ${dir}/A-x: ${dir}/A-x/A.toml and ${dir}/A-x/B.toml`,
			);
		}
	});
});

describe("non-UTF-8 preference file", () => {
	it("should_fail_with_rust_read_to_string_text", () => {
		const root = makeRoot();
		const file = put(root, ".fpt.toml", "");
		fs.writeFileSync(file, Buffer.from([0x6c, 0xff, 0x0a]));
		expect(() => lastSemester(root)).toThrow(`${file}: ${INVALID_UTF8}`);
		expect(INVALID_UTF8).toBe("stream did not contain valid UTF-8");
	});
});
