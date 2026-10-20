// Shared by the differential fuzz and the Rust-verified review cases: applies manifest operations through
// the TS core and reports the same per-operation outcomes as the tools/toml-fuzz binary.

import { writeFileSync } from "node:fs";
import { addItem, addSection, addSubtask, rateTarget, setDoneTarget } from "../src/storage/edit";
import { load } from "../src/storage/manifest";
import { refreshProgress } from "../src/storage/progress";

export type Op =
	| { op: "rate"; section: string | null; target: string; weight: number }
	| { op: "done"; section: string | null; target: string; done: boolean }
	| { op: "add_item"; section: string; kind: string; title: string; path: string | null }
	| { op: "add_subtask"; section: string; target: string; title: string; weight: number | null }
	| { op: "add_section"; title: string }
	| { op: "refresh" };

export interface Outcome {
	bytes: string;
	lines: string[];
}

/** Loads `manifest` from `path` and applies `ops`; a manifest that fails to load yields `load-error`. */
export function runTs(path: string, manifest: string, ops: readonly Op[]): Outcome {
	writeFileSync(path, manifest);
	let doc: ReturnType<typeof load>["doc"];
	try {
		doc = load(path).doc;
	} catch {
		return { bytes: "", lines: ["load-error"] };
	}
	const lines: string[] = [];
	for (const op of ops) {
		try {
			switch (op.op) {
				case "rate":
					rateTarget(doc, op.section ?? undefined, op.target, op.weight);
					break;
				case "done":
					setDoneTarget(doc, op.section ?? undefined, op.target, op.done);
					break;
				case "add_item":
					addItem(doc, op.section, op.kind, op.title, op.path ?? undefined);
					break;
				case "add_subtask":
					addSubtask(doc, op.section, op.target, op.title, op.weight ?? undefined);
					break;
				case "add_section":
					addSection(doc, op.title);
					break;
				case "refresh":
					refreshProgress(doc);
					break;
			}
			lines.push("ok");
		} catch (error) {
			lines.push(`err: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return { bytes: doc.toString(), lines };
}
