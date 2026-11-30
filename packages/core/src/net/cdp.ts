import WebSocket from "ws";
import { LiveError } from "./errors";
import { isObject, jget, jhas, now } from "./util";

const MAX_EVENTS = 256;
const BINARY = Symbol("binary");

/**
 * Hand-written Chrome DevTools Protocol client over `ws`: strictly sequential calls, `id` and `sessionId`
 * matching, at most 256 unrelated messages per call, every call bounded by an absolute deadline.
 * Error messages carry only a code, never protocol data.
 */
export class Cdp {
	/** Per call limit in milliseconds. */
	timeout: number;
	private readonly socket: WebSocket;
	private next = 0;
	private queue: (string | typeof BINARY)[] = [];
	private closed = false;
	private wake: (() => void) | null = null;

	private constructor(socket: WebSocket, timeout: number) {
		this.socket = socket;
		this.timeout = timeout;
		socket.on("message", (data, isBinary) => {
			this.queue.push(isBinary ? BINARY : (data as Buffer).toString("utf8"));
			this.notify();
		});
		const end = () => {
			this.closed = true;
			this.notify();
		};
		socket.on("close", end);
		socket.on("error", end);
	}

	/** Connects within `waitMs`; `timeout` is the per call limit (30 s in production). */
	static async connect(url: URL, waitMs: number, timeout = 30_000): Promise<Cdp> {
		if (url.port === "") throw new LiveError("browser", "invalid-debug-endpoint");
		const socket = new WebSocket(url.href, {
			maxPayload: 1024 * 1024,
			handshakeTimeout: Math.max(1, Math.ceil(waitMs)),
			followRedirects: false,
			perMessageDeflate: false,
		});
		await new Promise<void>((resolve, reject) => {
			socket.once("open", resolve);
			socket.once("error", (error: NodeJS.ErrnoException) => {
				reject(
					new LiveError(
						"browser",
						typeof error.code === "string" && error.code.startsWith("E")
							? "debug-connect-failed"
							: "debug-handshake-failed",
					),
				);
			});
		});
		return new Cdp(socket, timeout);
	}

	private notify(): void {
		const wake = this.wake;
		this.wake = null;
		wake?.();
	}

	/** Ids of calls that timed out; each is dropped when its late reply arrives, and all on `close`. */
	private readonly abandoned = new Set<number>();
	private turn: Promise<void> = Promise.resolve();

	private async take(deadline: number): Promise<string | typeof BINARY> {
		for (;;) {
			// browser.rs `bounds(deadline)` runs before every read, even when a message is already queued.
			const left = deadline - now();
			if (left <= 0) throw new LiveError("browser", "cdp-timeout");
			const message = this.queue.shift();
			if (message !== undefined) return message;
			if (this.closed) throw new LiveError("browser", "cdp-closed-or-invalid");
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, left);
				this.wake = () => {
					clearTimeout(timer);
					resolve();
				};
			});
			this.wake = null;
		}
	}

	/** One call at a time (Rust gets this from `&mut self`); the next call's deadline starts when it gets its turn. */
	call(method: string, params: unknown, session?: string): Promise<Record<string, unknown>> {
		const run = this.turn.then(() => this.exchange(method, params, session));
		this.turn = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	private async exchange(method: string, params: unknown, session?: string): Promise<Record<string, unknown>> {
		const deadline = now() + this.timeout;
		if (this.timeout <= 0) throw new LiveError("browser", "cdp-timeout");
		this.next += 1;
		const id = this.next;
		const request: Record<string, unknown> = { id, method, params };
		if (session !== undefined) request.sessionId = session;
		try {
			await new Promise<void>((resolve, reject) => {
				this.socket.send(JSON.stringify(request), (error) => (error ? reject(error) : resolve()));
			});
		} catch {
			throw new LiveError("browser", "cdp-send-failed");
		}
		for (let seen = 0; seen < MAX_EVENTS; seen++) {
			let message: string | typeof BINARY;
			try {
				message = await this.take(deadline);
			} catch (error) {
				if (error instanceof LiveError && error.code === "cdp-timeout") this.abandoned.add(id);
				throw error;
			}
			if (message === BINARY) throw new LiveError("browser", "cdp-closed-or-invalid");
			let value: unknown;
			try {
				value = JSON.parse(message);
			} catch {
				throw new LiveError("browser", "invalid-cdp-json");
			}
			if (jhas(value, "id")) {
				const replyId = jget(value, "id");
				if (typeof replyId !== "number" || !Number.isInteger(replyId) || replyId < 0) {
					throw new LiveError("browser", "invalid-cdp-id");
				}
				if (replyId !== id) {
					// Node can miss a deadline that Rust's sub-millisecond replies never miss; only the late reply
					// to a call this client abandoned is dropped, any other mismatch stays an error as in Rust.
					if (this.abandoned.delete(replyId)) continue;
					throw new LiveError("browser", "unexpected-cdp-response");
				}
				const replySession = jget(value, "sessionId");
				if ((typeof replySession === "string" ? replySession : undefined) !== session) {
					throw new LiveError("browser", "wrong-cdp-session");
				}
				if (jhas(value, "error")) {
					const text = jget(jget(value, "error"), "message");
					const transient =
						typeof text === "string" &&
						(text.includes("context was destroyed") ||
							text.includes("Cannot find context") ||
							text.includes("Cannot find default execution context"));
					throw new LiveError("browser", transient ? "context-changing" : "cdp-error");
				}
				const result = jget(value, "result");
				if (!isObject(result)) throw new LiveError("browser", "invalid-cdp-result");
				return result;
			}
			if (typeof jget(value, "method") !== "string") throw new LiveError("browser", "invalid-cdp-envelope");
		}
		throw new LiveError("browser", "cdp-event-limit");
	}

	/** Drops the connection without a closing handshake. */
	close(): void {
		this.abandoned.clear();
		this.socket.terminate();
	}
}
