import { describe, expect, it } from "vitest";
import type { Item, ListItemsResult } from "../src/contract";
import { OBSIDIAN_GRAPH_DEFAULTS, createSimulation, subjectDistance, type GraphConfig, type SimNode } from "../src/views/graph-forces";
import { buildGraphLayout, buildMultiSubjectGraphLayout } from "../src/views/graph-layout";
import { type Circle, freeSpot, placeSubjects, subjectCircle } from "../src/views/graph-map";

const SEMESTER = "2026-2027/winter";
const config: GraphConfig = { ...OBSIDIAN_GRAPH_DEFAULTS, nodeColors: {} };

function list(code: string, title: string, items: number): ListItemsResult {
	return {
		subject: { code, title, manifest: `/x/${code}.toml`, folder: `/x/${title}` },
		sections: [{ id: "s", title: "Lectures", path: null, source_url: null }],
		items: Array.from({ length: items }, (_, i): Item => ({
			id: `i${i}`, address: `i${i}`, number: String(i + 1), section: "s", kind: "file", title: `File ${i}`, path: `f${i}.pdf`, status: "TRACKED",
			rating: null, done: false, state: "not done", progress: null, source_url: null, attachments: [], subtasks: [],
		})),
		untracked: [],
		progress: { rated_items: 0, unrated_items: items, completed_weight: 0, total_weight: 0, percent: null, bar: "" },
	};
}

const map = (...subjects: [string, ListItemsResult][]) =>
	buildMultiSubjectGraphLayout(subjects.map(([subject, data]) => ({ semester: SEMESTER, subject, data })));

describe("freeSpot", () => {
	const distance = (a: number, b: number): number => a + b + 10;

	it("takes the free spot nearest to the wanted one", () => {
		expect(freeSpot(50, [], { x: 3, y: 4 }, distance)).toEqual({ x: 3, y: 4 });
		const taken: Circle[] = [{ x: 0, y: 0, r: 100 }];
		expect(freeSpot(50, taken, { x: 500, y: 0 }, distance)).toEqual({ x: 160, y: 0 });
	});

	it("never touches a circle, whatever their sizes are", () => {
		const taken: Circle[] = [];
		for (let i = 0; i < 30; i++) {
			const r = 40 + ((i * 137) % 400);
			const spot = freeSpot(r, taken, { x: 0, y: 0 }, distance);
			for (const c of taken) expect(Math.hypot(c.x - spot.x, c.y - spot.y)).toBeGreaterThanOrEqual(distance(r, c.r) - 1e-3);
			taken.push({ ...spot, r });
		}
	});
});

describe("placeSubjects", () => {
	const circles = (nodes: SimNode[]): Map<string, Circle> => {
		const ids = [...new Set(nodes.map((n) => n.node.subjectGroup ?? ""))];
		return new Map(ids.map((id) => [id, subjectCircle(nodes.filter((n) => n.node.subjectGroup === id), 1)]));
	};

	it("puts a new subject beside the others, which neither it nor the forces move", () => {
		const two = map(["ISS", list("ISS", "Signals", 20)], ["ISS/Nextcloud", list("ISS", "Shared materials", 60)]);
		const before = placeSubjects(two, two.nodes, two.edges, new Map(), config);
		expect(before.size).toBe(two.nodes.length);

		const three = map(["ISS", list("ISS", "Signals", 20)], ["ISS/Nextcloud", list("ISS", "Shared materials", 60)], ["IFJ", list("IFJ", "Languages", 5)]);
		const added = placeSubjects(three, three.nodes, three.edges, before, config);
		expect([...added.keys()].every((id) => id.startsWith(`subj:${SEMESTER}/IFJ::`))).toBe(true);

		const nodes = three.nodes.map((node): SimNode => ({ id: node.id, node, ...(before.get(node.id) ?? added.get(node.id)!) }));
		const at = [...circles(nodes).values()];
		expect(at).toHaveLength(3);
		at.forEach((a, i) => {
			for (const b of at.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(subjectDistance(a.r, b.r, 1) - 1e-3);
		});

		const { simulation } = createSimulation(nodes, three.edges, config, false, undefined, { multiSubject: true });
		simulation.alpha(0.3).tick(60);
		[...circles(nodes).values()].forEach((c, i) => expect(Math.hypot(c.x - at[i]!.x, c.y - at[i]!.y)).toBeLessThan(30));
	});

	it("shapes a graph of one subject around 0,0", () => {
		const layout = buildGraphLayout(list("ISS", "Signals", 300));
		const placed = placeSubjects(layout, layout.nodes, layout.edges, new Map(), config);
		expect(placed.size).toBe(layout.nodes.length);
		const hub = placed.get("course:ISS")!;
		expect(Math.hypot(hub.x, hub.y)).toBeLessThan(400);
		expect(placeSubjects(layout, layout.nodes, layout.edges, placed, config).size).toBe(0);
	});
});
