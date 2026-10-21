// Per-key FIFO writer queue. Must not import "obsidian": it is unit-tested directly in Node.
//
// replace_checked (the manifest compare-and-swap) is not a lock: an import keeps the manifest snapshot it
// read for its whole download, and any study write landing meanwhile makes the import fail at the end with
// `changed since read; retry`. The Backend therefore holds one key per subject folder for the duration of an
// import (tag "import") or adopt --apply (tag "adopt"). A study write (tag "study") to a subject whose key is
// held or queued by an import/adopt is refused up front by the Backend; it only waits for earlier study writes.
//
// Waiting cannot deadlock as long as nothing awaits a queued write from inside a held section: the import
// holder is released when its process settles (its own deadline is 30 minutes), and study sections only
// run engine calls; the view refresh runs after the key is released.

export type Release = () => void;

interface Waiter {
	/** What the waiter will do once it holds the key (see `tags`). */
	tag?: string;
	grant: (release: Release) => void;
	reject: (reason: unknown) => void;
	signal?: AbortSignal;
	onAbort?: () => void;
}

export class WriterQueue {
	private readonly waiting = new Map<string, Waiter[]>();
	/** Held keys and the tag of their holder. */
	private readonly held = new Map<string, string | undefined>();

	/** True while someone holds `key` (waiters may be queued behind it). */
	isHeld(key: string): boolean {
		return this.held.has(key);
	}

	/** Tags of the holder of `key` followed by its waiters, in queue order (an untagged entry is `undefined`). */
	tags(key: string): (string | undefined)[] {
		if (!this.held.has(key)) return [];
		return [this.held.get(key), ...(this.waiting.get(key) ?? []).map((waiter) => waiter.tag)];
	}

	/** Number of callers queued behind the current holder of `key`. */
	waiters(key: string): number {
		return this.waiting.get(key)?.length ?? 0;
	}

	/** Take `key` right now if nobody holds or awaits it; otherwise null. */
	tryAcquire(key: string, tag?: string): Release | null {
		if (this.held.has(key) || (this.waiting.get(key)?.length ?? 0) > 0) return null;
		this.held.set(key, tag);
		return this.releaser(key);
	}

	/** Wait for `key`. An aborted `signal` stops the wait and rejects with the signal's reason. */
	acquire(key: string, signal?: AbortSignal, tag?: string): Promise<Release> {
		const immediate = signal?.aborted ? null : this.tryAcquire(key, tag);
		if (immediate) return Promise.resolve(immediate);
		if (signal?.aborted) return Promise.reject(signal.reason);
		return new Promise<Release>((resolve, reject) => {
			const waiter: Waiter = { tag, grant: resolve, reject, signal };
			if (signal) {
				waiter.onAbort = () => {
					const queue = this.waiting.get(key) ?? [];
					const index = queue.indexOf(waiter);
					if (index < 0) return;
					queue.splice(index, 1);
					if (queue.length === 0) this.waiting.delete(key);
					reject(signal.reason);
				};
				signal.addEventListener("abort", waiter.onAbort, { once: true });
			}
			const queue = this.waiting.get(key);
			if (queue) queue.push(waiter);
			else this.waiting.set(key, [waiter]);
		});
	}

	/** Run `task` while holding `key`; the key is released however the task settles. */
	async run<T>(key: string, task: () => Promise<T>, signal?: AbortSignal, tag?: string): Promise<T> {
		const release = await this.acquire(key, signal, tag);
		try {
			return await task();
		} finally {
			release();
		}
	}

	private releaser(key: string): Release {
		let released = false;
		return () => {
			if (released) return;
			released = true;
			const queue = this.waiting.get(key);
			const next = queue?.shift();
			if (queue && queue.length === 0) this.waiting.delete(key);
			if (!next) {
				this.held.delete(key);
				return;
			}
			// Hand the key over without ever marking it free, so a newcomer cannot jump the queue.
			if (next.signal && next.onAbort) next.signal.removeEventListener("abort", next.onAbort);
			this.held.set(key, next.tag);
			next.grant(this.releaser(key));
		};
	}
}
