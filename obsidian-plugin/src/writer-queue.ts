// Per-key FIFO writer queue. Must not import "obsidian": it is unit-tested directly in Node.
//
// replace_checked (the manifest compare-and-swap) is not a lock: an import keeps the manifest snapshot it
// read for its whole download, and any study write landing meanwhile makes the import fail at the end with
// `changed since read; retry`. The Backend therefore holds one key per subject folder for the duration of an
// import, and study writes to that subject wait for the key instead of writing under the import.
//
// Waiting cannot deadlock as long as nothing awaits a queued write from inside a held section: the import
// holder is released when its process settles (its own deadline is 30 minutes), and study sections only
// run engine calls plus the view refresh callback, which reads.

export type Release = () => void;

interface Waiter {
	grant: (release: Release) => void;
	reject: (reason: unknown) => void;
	signal?: AbortSignal;
	onAbort?: () => void;
}

export class WriterQueue {
	private readonly waiting = new Map<string, Waiter[]>();
	private readonly held = new Set<string>();

	/** True while someone holds `key` (waiters may be queued behind it). */
	isHeld(key: string): boolean {
		return this.held.has(key);
	}

	/** Number of callers queued behind the current holder of `key`. */
	waiters(key: string): number {
		return this.waiting.get(key)?.length ?? 0;
	}

	/** Take `key` right now if nobody holds or awaits it; otherwise null. */
	tryAcquire(key: string): Release | null {
		if (this.held.has(key) || (this.waiting.get(key)?.length ?? 0) > 0) return null;
		this.held.add(key);
		return this.releaser(key);
	}

	/** Wait for `key`. An aborted `signal` stops the wait and rejects with the signal's reason. */
	acquire(key: string, signal?: AbortSignal): Promise<Release> {
		const immediate = signal?.aborted ? null : this.tryAcquire(key);
		if (immediate) return Promise.resolve(immediate);
		if (signal?.aborted) return Promise.reject(signal.reason);
		return new Promise<Release>((resolve, reject) => {
			const waiter: Waiter = { grant: resolve, reject, signal };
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
	async run<T>(key: string, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
		const release = await this.acquire(key, signal);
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
			next.grant(this.releaser(key));
		};
	}
}
