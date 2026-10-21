// Contract integers (`Int`) are a number while exact and a bigint beyond 2^53. Views that do arithmetic or
// set CSS/ARIA values convert with toNumber; labels print the Int itself (String(bigint) is exact).

import type { Int } from "./contract";

/** Exact for every value in the safe-integer range; beyond it the double rounds, which only matters for display maths. */
export function toNumber(value: Int): number {
	return typeof value === "bigint" ? Number(value) : value;
}

export function toNumberOrNull(value: Int | null): number | null {
	return value === null ? null : toNumber(value);
}
