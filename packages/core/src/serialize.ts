// JSON text for results that may hold integers beyond 2^53. The Rust CLI prints exact i64 values, so
// results keep such integers as bigint and this serializer writes them as plain integer digits.

import { randomUUID } from "node:crypto";
import type { Int } from "./contract";

/** A number while it is exact, a bigint beyond the safe integer range. */
export function jsonInt(value: bigint): Int {
	return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
}

/**
 * `JSON.stringify` that accepts bigint and writes it as an exact integer. Use it for every result that
 * contains `Int` fields (progress weights, ratings); plain `JSON.stringify` throws on bigint.
 */
export function toJson(value: unknown, space?: string | number): string {
	const tag = randomUUID();
	const text = JSON.stringify(
		value,
		(_key, item: unknown) => (typeof item === "bigint" ? `${tag}:${item.toString()}` : item),
		space,
	);
	return text.replace(new RegExp(`"${tag}:(-?[0-9]+)"`, "g"), "$1");
}
