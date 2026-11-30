import * as fs from "node:fs";
import { ioError, safePath, writeAll } from "./workspace";

export function createNote(note: string, initial: Buffer): void {
	safePath(note);
	let fd: number;
	try {
		fd = fs.openSync(note, "wx");
	} catch (error) {
		throw ioError(note, error);
	}
	try {
		writeAll(fd, initial);
		fs.fsyncSync(fd);
	} catch (error) {
		fs.closeSync(fd);
		discardNote(note, initial, ioError(note, error));
	}
	fs.closeSync(fd);
}

/** Removes a note this command just created if it is still untouched; rethrows with a recovery hint otherwise. */
export function discardNote(note: string, initial: Buffer, cause: unknown): never {
	let untouched = false;
	try {
		untouched = fs.readFileSync(note).equals(initial);
		if (untouched) fs.rmSync(note);
	} catch {
		untouched = false;
	}
	if (untouched) throw cause;
	throw new Error(`${cause instanceof Error ? cause.message : String(cause)}; recover note at ${note}`);
}
