// Contract integers arrive as bigint beyond 2^53 (core keeps them exact). Views must keep every safe-range value
// exact and never throw on a bigint.
import { describe, expect, it } from "vitest";
import type { Item, Progress } from "../src/contract";
import { toNumber } from "../src/num";
import { buildGraphLayout, effectiveRating, nodeRadius } from "../src/views/graph-layout";

const progress = (over: Partial<Progress>): Progress => ({
	rated_items: 0, unrated_items: 0, completed_weight: 0, total_weight: 0, percent: null, bar: "", ...over,
});
const item = (over: Partial<Item>): Item => ({
	id: "a", address: "a", number: "1", section: "s", kind: "note", title: "t", path: null, status: "TRACKED",
	rating: null, done: false, state: "not done", progress: null, source_url: null, attachments: [], subtasks: [], ...over,
});

describe("bigint contract values in views", () => {
	it("toNumber is exact for the whole safe range and for bigint inside it", () => {
		expect(toNumber(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
		expect(toNumber(BigInt(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
		expect(toNumber(-BigInt(Number.MAX_SAFE_INTEGER))).toBe(-Number.MAX_SAFE_INTEGER);
	});

	it("sizes nodes from bigint ratings and from bigint progress sums", () => {
		expect(nodeRadius(7n)).toBe(nodeRadius(7));
		expect(nodeRadius(2n ** 62n)).toBe(30);
		const parent = item({ progress: progress({ rated_items: 2n, total_weight: 14n }) });
		expect(effectiveRating(parent)).toBe(7);
		expect(effectiveRating(item({ progress: progress({ rated_items: 3, total_weight: 2n ** 62n }) }))).toBe(10);
	});

	it("keeps a huge rating exact in the graph node", () => {
		const huge = 2n ** 62n + 1n;
		const layout = buildGraphLayout({
			subject: { code: "IAL", title: "Algorithms", manifest: "/m/IAL.toml", folder: "/m" },
			sections: [{ id: "s", title: "S", path: null, source_url: null }],
			items: [item({ rating: huge })],
			untracked: [],
			progress: progress({}),
		});
		const node = layout.nodes.find((n) => n.kind === "item");
		expect(node?.rating).toBe(huge);
		expect(String(node?.rating)).toBe("4611686018427387905");
		expect(node?.r).toBe(30);
	});
});
