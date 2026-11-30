import * as fs from "node:fs";
import { rustJoin, safePath, writeAll } from "../storage/workspace";
import { LiveError } from "./errors";

let NEXT = 0;
const nextId = (): number => NEXT++;

/**
 * Port of `OwnedStage`: a 0700 directory `fpt-session-<pid>-<nanos>-<n>`. TypeScript has no `Drop`, so callers
 * run `cleanup()` (or `dispose()` for the best-effort drop) in `try/finally`; `retain()` keeps the directory
 * through `dispose()`, like `retain_on_drop`.
 */
export class OwnedStage {
	readonly root: string;
	private cleaned = false;
	private retained = false;

	private constructor(root: string) {
		this.root = root;
	}

	static create(parentPath: string): OwnedStage {
		let parent: string;
		try {
			// The system temp dir may sit behind an OS symlink (macOS: /var -> /private/var).
			parent = fs.realpathSync(parentPath);
		} catch {
			throw new LiveError("stage", "missing-parent");
		}
		try {
			safePath(parent);
		} catch {
			throw new LiveError("stage", "unsafe-parent");
		}
		let isDir = false;
		try {
			isDir = fs.statSync(parent).isDirectory();
		} catch {
			// missing
		}
		if (!isDir) throw new LiveError("stage", "missing-parent");
		for (let attempt = 0; attempt < 32; attempt++) {
			const stamp = BigInt(Date.now()) * 1_000_000n + BigInt(Math.floor(performance.now() * 1e6) % 1_000_000);
			const root = rustJoin(parent, `fpt-session-${process.pid}-${stamp}-${nextId()}`);
			try {
				fs.mkdirSync(root, { mode: 0o700 });
				return new OwnedStage(root);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
				throw new LiveError("stage", "create-failed");
			}
		}
		throw new LiveError("stage", "allocation-failed");
	}

	retain(): void {
		this.retained = true;
	}

	cleanup(): void {
		if (this.cleaned) return;
		try {
			safePath(this.root);
		} catch {
			throw new LiveError("cleanup", "unsafe-stage");
		}
		try {
			fs.rmSync(this.root, { recursive: true });
			this.cleaned = true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				this.cleaned = true;
				return;
			}
			throw new LiveError("cleanup", "stage-remove-failed");
		}
	}

	/** What `Drop` does: remove the directory unless retained; failures are ignored. */
	dispose(): void {
		if (this.retained) return;
		try {
			this.cleanup();
		} catch {
			// best effort
		}
	}

	/** A fresh 0600 `download-<n>.part` file, created exclusively. */
	allocate(): PartialFile {
		if (this.cleaned) throw new LiveError("stage", "already-cleaned");
		try {
			safePath(this.root);
		} catch {
			throw new LiveError("stage", "unsafe-stage");
		}
		const path = rustJoin(this.root, `download-${nextId()}.part`);
		let fd: number;
		try {
			fd = fs.openSync(path, "wx", 0o600);
		} catch {
			throw new LiveError("stage", "file-create-failed");
		}
		return new PartialFile(path, fd);
	}
}

/** A staged download in progress; removed unless `keep()` ran. */
export class PartialFile {
	readonly path: string;
	private fd: number | null;
	private kept = false;

	constructor(path: string, fd: number) {
		this.path = path;
		this.fd = fd;
	}

	write(bytes: Uint8Array): void {
		if (this.fd === null) throw new LiveError("stage", "write-failed");
		try {
			writeAll(this.fd, bytes);
		} catch {
			throw new LiveError("stage", "write-failed");
		}
	}

	sync(): void {
		if (this.fd === null) throw new LiveError("stage", "sync-failed");
		try {
			fs.fsyncSync(this.fd);
		} catch {
			throw new LiveError("stage", "sync-failed");
		}
	}

	private close(): void {
		if (this.fd !== null) {
			try {
				fs.closeSync(this.fd);
			} catch {
				// already closed
			}
			this.fd = null;
		}
	}

	keep(): void {
		this.kept = true;
		this.close();
	}

	/** The `Drop` of an unkept file: close and unlink. */
	discard(): void {
		this.close();
		if (!this.kept) {
			try {
				fs.rmSync(this.path, { force: true });
			} catch {
				// best effort
			}
		}
	}
}

/**
 * Port of `sweep_dead_sessions`: removes `fpt-session-<pid>-*` directories under `parent` owned by the user
 * owning `own` and by a dead process (and not holding a live Chrome `SingletonLock`). Best effort; returns the count.
 */
export function sweepDeadSessions(parent: string, own: string): number {
	if (process.platform === "win32") return 0;
	let uid: number;
	try {
		uid = fs.statSync(own).uid;
	} catch {
		return 0;
	}
	// Without /proc liveness is unknown, so nothing is treated as dead.
	const alive = (pid: number): boolean => !fs.existsSync("/proc/self") || fs.existsSync(`/proc/${pid}`);
	const u32 = (text: string | undefined): number | undefined => {
		if (text === undefined || !/^\+?[0-9]+$/.test(text)) return undefined;
		const n = Number(text);
		return n <= 0xffff_ffff ? n : undefined;
	};
	let entries: string[];
	try {
		entries = fs.readdirSync(parent);
	} catch {
		return 0;
	}
	let removed = 0;
	for (const name of entries) {
		if (!name.startsWith("fpt-session-")) continue;
		const pid = u32(name.slice("fpt-session-".length).split("-")[0]);
		if (pid === undefined) continue;
		const path = rustJoin(parent, name);
		let meta: fs.Stats;
		try {
			meta = fs.lstatSync(path);
		} catch {
			continue;
		}
		if (!meta.isDirectory() || meta.uid !== uid || alive(pid)) continue;
		let chromeAlive = false;
		try {
			const link = fs.readlinkSync(rustJoin(path, "SingletonLock"));
			const chrome = u32(link.split("-").pop());
			chromeAlive = chrome !== undefined && alive(chrome);
		} catch {
			// no lock
		}
		if (chromeAlive) continue;
		try {
			fs.rmSync(path, { recursive: true });
			removed++;
		} catch {
			// keep going
		}
	}
	return removed;
}
