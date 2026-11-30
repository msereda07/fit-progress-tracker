import { describe, expect, it } from "vitest";
import { WriterQueue } from "../src/writer-queue";

describe("WriterQueue", () => {
	it("hands a key to waiters in FIFO order and never lets a newcomer jump the queue", async () => {
		const queue = new WriterQueue();
		const first = queue.tryAcquire("a");
		expect(first).not.toBeNull();
		expect(queue.tryAcquire("a")).toBeNull();
		const order: string[] = [];
		const second = queue.run("a", async () => { order.push("second"); });
		const third = queue.run("a", async () => { order.push("third"); });
		expect(queue.waiters("a")).toBe(2);
		first?.();
		// the key went straight to the first waiter, so it is still held and a newcomer must queue
		expect(queue.tryAcquire("a")).toBeNull();
		await Promise.all([second, third]);
		expect(order).toEqual(["second", "third"]);
		expect(queue.isHeld("a")).toBe(false);
		expect(queue.waiters("a")).toBe(0);
	});

	it("keys are independent", async () => {
		const queue = new WriterQueue();
		const held = queue.tryAcquire("a");
		await expect(queue.run("b", async () => "ran")).resolves.toBe("ran");
		held?.();
	});

	it("releases the key when the task throws, and release is idempotent", async () => {
		const queue = new WriterQueue();
		await expect(queue.run("a", async () => { throw new Error("boom"); })).rejects.toThrow("boom");
		expect(queue.isHeld("a")).toBe(false);
		const release = queue.tryAcquire("a");
		const next = queue.tryAcquire("a");
		expect(next).toBeNull();
		release?.();
		release?.();
		expect(queue.isHeld("a")).toBe(false);
	});

	it("an aborted wait leaves the queue and rejects with the abort reason", async () => {
		const queue = new WriterQueue();
		const held = queue.tryAcquire("a");
		const controller = new AbortController();
		const waiting = queue.acquire("a", controller.signal);
		const later = queue.run("a", async () => "later");
		expect(queue.waiters("a")).toBe(2);
		controller.abort(new Error("stop waiting"));
		await expect(waiting).rejects.toThrow("stop waiting");
		expect(queue.waiters("a")).toBe(1);
		held?.();
		await expect(later).resolves.toBe("later");
		await expect(queue.acquire("a", controller.signal)).rejects.toThrow("stop waiting");
		expect(queue.isHeld("a")).toBe(false);
	});
});
