import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { envelope, finished, FixtureDir, ndjson, runCli, spawnCli, withDeadline } from "../src/index";

const SEMESTER = "2026-2027/winter";

class Root {
	readonly dir: FixtureDir;

	constructor(name: string) {
		this.dir = new FixtureDir(`fpt-adopt-${name}`);
		fs.mkdirSync(this.term(), { recursive: true });
	}

	get path(): string {
		return this.dir.path;
	}

	term(): string {
		return path.join(this.path, SEMESTER);
	}

	write(relative: string, bytes: string): void {
		this.dir.write(relative, bytes);
	}

	args(args: readonly string[]): string[] {
		return ["--root", this.path, "--json", ...args];
	}

	/** Runs one command and returns its envelope (the only stdout line). */
	json(args: readonly string[]): any {
		return envelope(runCli(this.args(args)));
	}

	ok(args: readonly string[]): any {
		const value = this.json(args);
		expect(value.ok, JSON.stringify(value)).toBe(true);
		return value.result;
	}

	adopt(folder: string, extra: readonly string[]): any {
		return this.json(["adopt", "--semester", SEMESTER, "--folder", folder, ...extra]);
	}

	listItems(code: string): any {
		return this.ok(["list-items", "--semester", SEMESTER, "--subject", code]);
	}
}

/** Like `support::snapshot` but also records directories and symlinks, as adopt.rs did. */
function snapshot(dir: string): Map<string, Buffer> {
	const found = new Map<string, Buffer>();
	const visit = (current: string): void => {
		for (const name of fs.readdirSync(current)) {
			const full = path.join(current, name);
			const relative = path.relative(dir, full);
			const meta = fs.lstatSync(full);
			if (meta.isSymbolicLink()) {
				found.set(relative, Buffer.from("<symlink>"));
			} else if (meta.isDirectory()) {
				found.set(relative, Buffer.from("<dir>"));
				visit(full);
			} else {
				found.set(relative, fs.readFileSync(full));
			}
		}
	};
	visit(dir);
	return found;
}

/** Rust `i["path"].as_str().unwrap()` over `items.as_array().unwrap()`. */
function paths(items: any): string[] {
	expect(Array.isArray(items), JSON.stringify(items)).toBe(true);
	return (items as any[]).map((i) => {
		expect(typeof i.path, JSON.stringify(i)).toBe("string");
		return i.path;
	});
}

function populate(root: Root, folder: string): void {
	const base = `${SEMESTER}/${folder}`;
	root.write(`${base}/readme.txt`, "root file");
	root.write(`${base}/intro.md`, "# Intro\n");
	root.write(`${base}/intro.pdf`, "%PDF intro");
	root.write(`${base}/lectures/10 Graphs.pdf`, "%PDF 10");
	root.write(`${base}/lectures/2 Lists.pdf`, "%PDF 2");
	root.write(`${base}/labs/a/task.md`, "a");
	root.write(`${base}/labs/b/task.md`, "b");
	root.write(`${base}/.obsidian/app.json`, "{}");
	root.write(`${base}/.fit-state.toml`, "x = 1\n");
	root.write(`${base}/lectures/.hidden.pdf`, "hidden");
	if (process.platform !== "win32") fs.symlinkSync("/etc/hostname", path.join(root.path, base, "link.txt"));
}

describe("adopt", () => {
	it("folder_without_manifest_needs_code_then_applies", () => {
		const root = new Root("create");
		populate(root, "Algoritmy");
		const rel = `${SEMESTER}/Algoritmy`;
		const before = snapshot(root.path);

		const planEnvelope = root.adopt(rel, []);
		expect(planEnvelope.ok, JSON.stringify(planEnvelope)).toBe(true);
		const plan = planEnvelope.result;
		expect(plan.mode).toBe("plan");
		expect(plan.placement).toBe("ok");
		expect(plan.needs).toEqual(["code", "title"]);
		expect(plan.manifest).toBeNull();
		expect(plan.base_sha256).toBeNull();
		expect(plan).not.toHaveProperty("added");
		expect(plan.existing).toEqual({ items: 0, rated: 0, done: 0 });
		expect(Array.isArray(plan.sections), JSON.stringify(plan)).toBe(true);
		for (const s of plan.sections) {
			expect(typeof s.title, JSON.stringify(s)).toBe("string");
			expect(typeof s.new, JSON.stringify(s)).toBe("boolean");
		}
		const sections = plan.sections.map((s: any) => [s.title, s.new]);
		expect(sections).toEqual([
			["labs", true],
			["lectures", true],
			["General", true],
		]);
		// Natural order, companion folded into the note, collision titled by path.
		expect(paths(plan.items)).toEqual([
			"labs/a/task.md",
			"labs/b/task.md",
			"lectures/2 Lists.pdf",
			"lectures/10 Graphs.pdf",
			"intro.md",
			"readme.txt",
		]);
		const items = plan.items;
		expect(items[0].title).toBe("task");
		expect(items[1].title).toBe("labs/b/task.md");
		expect(items[0].kind).toBe("note");
		expect(items[2].kind).toBe("file");
		expect(items[4].companions).toEqual(["intro.pdf"]);
		expect(Array.isArray(plan.skipped), JSON.stringify(plan.skipped)).toBe(true);
		for (const s of plan.skipped) expect(typeof s.path, JSON.stringify(s)).toBe("string");
		const skipped: string[] = plan.skipped.map((s: any) => s.path);
		expect(skipped).toContain(".obsidian");
		expect(skipped).toContain(".fit-state.toml");
		expect(skipped).toContain("lectures/.hidden.pdf");
		if (process.platform !== "win32") expect(skipped).toContain("link.txt");
		expect(snapshot(root.path), "plan must not write").toEqual(before);

		// Apply refuses until code and title are known.
		const refused = root.adopt(rel, ["--apply", "--base-sha256", "none"]);
		expect(refused.ok).toBe(false);
		expect(refused.error.code).toBe("usage");
		expect(snapshot(root.path)).toEqual(before);

		const appliedEnvelope = root.adopt(rel, ["--apply", "--base-sha256", "none", "--code", "IAL", "--title", "Algoritmy"]);
		expect(appliedEnvelope.ok, JSON.stringify(appliedEnvelope)).toBe(true);
		const applied = appliedEnvelope.result;
		expect(applied.mode).toBe("apply");
		expect(applied.added).toEqual({ sections: 3, items: 6 });
		expect(applied.manifest.endsWith("Algoritmy/IAL.toml")).toBe(true);
		expect(applied.base_sha256.length).toBe(64);

		// Only the manifest appeared; every user file is byte-identical.
		const after = snapshot(root.path);
		expect(after.delete(`${rel}/IAL.toml`)).toBe(true);
		expect(after).toEqual(before);

		const listed = root.listItems("IAL");
		expect(listed.subject.title).toBe("Algoritmy");
		expect(listed.sections.map((s: any) => s.title)).toEqual(["labs", "lectures", "General"]);
		const intro = listed.items.find((i: any) => i.path === "intro.md");
		expect(intro).toBeDefined();
		expect(intro.section).toBe("general");
		expect(intro.companions).toEqual(["intro.pdf"]);
		expect(intro.status).toBe("TRACKED");
		expect(Array.isArray(listed.untracked), JSON.stringify(listed.untracked)).toBe(true);
		const untracked: string[] = listed.untracked;
		expect(untracked.includes("intro.pdf"), JSON.stringify(untracked)).toBe(false);

		// Re-running adopt on the adopted folder plans nothing.
		const again = root.ok(["adopt", "--semester", SEMESTER, "--folder", rel]);
		expect(again.needs).toEqual([]);
		expect(again.items).toEqual([]);
		expect(again.existing.items).toBe(6);
	});

	it("inferred_code_needs_nothing", () => {
		const root = new Root("infer");
		root.write(`${SEMESTER}/IZP-Programovani-v-C/a.md`, "a");
		const rel = `${SEMESTER}/IZP-Programovani-v-C`;
		const plan = root.ok(["adopt", "--semester", SEMESTER, "--folder", rel]);
		expect(plan.needs).toEqual([]);
		expect(plan.code).toBe("IZP");
		expect(plan.title).toBe("Programovani v C");
		root.ok(["adopt", "--semester", SEMESTER, "--folder", rel, "--apply", "--base-sha256", "none"]);
		expect(root.listItems("IZP").items.length).toBe(1);
	});

	it("existing_manifest_is_append_only_and_second_apply_is_noop", () => {
		const root = new Root("append");
		for (const args of [
			["create-subject", "--code", "IAL", "--title", "Algoritmy"],
			["add-section", "--subject", "IAL", "--title", "Week"],
			["add", "--subject", "IAL", "--section", "week", "--kind", "task", "--title", "Own"],
			["rate", "--subject", "IAL", "--item", "manual-1", "--rating", "7"],
			["done", "--subject", "IAL", "--item", "manual-1", "--set", "true"],
		]) {
			root.ok([...args, "--semester", SEMESTER]);
		}
		const rel = `${SEMESTER}/IAL-Algoritmy`;
		root.write(`${rel}/Week/slides.pdf`, "%PDF");
		root.write(`${rel}/notes.md`, "mine\n");

		const plan = root.ok(["adopt", "--semester", SEMESTER, "--folder", rel]);
		expect(plan.needs).toEqual([]);
		expect(plan.existing).toEqual({ items: 1, rated: 1, done: 1 });
		expect(plan.sections).toEqual([
			{ title: "Week", new: false },
			{ title: "General", new: true },
		]);
		expect(typeof plan.base_sha256, JSON.stringify(plan)).toBe("string");
		const hash: string = plan.base_sha256;
		const manifest = fs.readFileSync(plan.manifest);
		expect(hash.length).toBe(64);

		const apply = (base: string): any => root.adopt(rel, ["--apply", "--base-sha256", base]);
		const applied = apply(hash);
		expect(applied.ok, JSON.stringify(applied)).toBe(true);
		expect(applied.result.added).toEqual({ sections: 1, items: 2 });
		const after = fs.readFileSync(applied.result.manifest);
		expect(after.equals(manifest)).toBe(false);

		const listed = root.listItems("IAL");
		const own = listed.items[0];
		expect([own.id, own.rating, own.done]).toEqual(["manual-1", 7, true]);
		expect(listed.items.length).toBe(3);

		// Second apply with the new hash: nothing to add, file untouched.
		const second = apply(applied.result.base_sha256);
		expect(second.ok, JSON.stringify(second)).toBe(true);
		expect(second.result.added).toEqual({ sections: 0, items: 0 });
		expect(second.result.items).toEqual([]);
		expect(fs.readFileSync(second.result.manifest).equals(after)).toBe(true);
		expect(second.result.base_sha256).toBe(applied.result.base_sha256);
	});

	it("stale_or_malformed_base_hash_is_rejected", () => {
		const root = new Root("conflict");
		const rel = `${SEMESTER}/IAL-Algoritmy`;
		root.ok(["create-subject", "--semester", SEMESTER, "--code", "IAL", "--title", "Algoritmy"]);
		const plan = root.ok(["adopt", "--semester", SEMESTER, "--folder", rel]);
		const hash: string = plan.base_sha256;
		const manifest: string = plan.manifest;

		const edited = Buffer.concat([fs.readFileSync(manifest), Buffer.from("# edited meanwhile\n")]);
		fs.writeFileSync(manifest, edited);

		const stale = root.adopt(rel, ["--apply", "--base-sha256", hash]);
		expect(stale.ok).toBe(false);
		expect(stale.error.code, JSON.stringify(stale)).toBe("conflict");
		expect(stale.error.message).toContain("changed since read; retry");
		expect(fs.readFileSync(manifest).equals(edited)).toBe(true);

		const malformed = root.adopt(rel, ["--apply", "--base-sha256", "abc"]);
		expect(malformed.error.code, JSON.stringify(malformed)).toBe("usage");
		const missing = root.adopt(rel, ["--apply"]);
		expect(missing.error.code, JSON.stringify(missing)).toBe("usage");
		const planWithHash = root.adopt(rel, ["--base-sha256", hash]);
		expect(planWithHash.error.code, JSON.stringify(planWithHash)).toBe("usage");

		// A manifest that appeared after planning an empty folder is also a conflict.
		const none = root.adopt(rel, ["--apply", "--base-sha256", "none"]);
		expect(none.error.code, JSON.stringify(none)).toBe("conflict");
	});

	it("folder_outside_semester_reports_suggested_path", () => {
		const root = new Root("outside");
		root.write("Loose/IAL-notes/a.md", "a");
		const plan = root.ok(["adopt", "--semester", SEMESTER, "--folder", "Loose/IAL-notes"]);
		expect(plan.placement).toBe("outside-semester");
		const suggested: string = plan.suggested_path;
		expect(suggested.endsWith("2026-2027/winter/IAL-notes"), suggested).toBe(true);
		expect(fs.existsSync(path.join(root.term(), "IAL-notes"))).toBe(false);

		for (const bad of ["../x", "/tmp", "missing-dir"]) {
			const failed = root.adopt(bad, []);
			expect(failed.ok, bad).toBe(false);
		}
	});

	it("events_stream_scan_index_commit_before_the_envelope", async () => {
		const root = new Root("events");
		const rel = `${SEMESTER}/IAL-Algoritmy`;
		root.write(`${rel}/a.md`, "a");
		const child = spawnCli(
			root.args(["--events", "adopt", "--semester", SEMESTER, "--folder", rel, "--apply", "--base-sha256", "none"]),
		);
		child.stdin.on("error", () => {});
		// Keep stdin open until the envelope arrives: EOF means cancel.
		let pending: Buffer = Buffer.alloc(0);
		let seenEnvelope!: () => void;
		const envelopeSeen = new Promise<void>((resolve) => (seenEnvelope = resolve));
		child.stdout.on("data", (chunk: Buffer) => {
			pending = Buffer.concat([pending, chunk]);
			if (pending.includes(0x0a)) {
				const complete = pending.subarray(0, pending.lastIndexOf(0x0a) + 1);
				if (ndjson(complete).some((value) => "ok" in value)) seenEnvelope();
			}
		});
		const done = finished(child);
		await withDeadline(Promise.race([envelopeSeen, done]), 60_000, "envelope line");
		child.stdin.end();
		const output = await withDeadline(done, 60_000, "CLI exit");
		expect(output.status, output.stderr).toBe(0);
		const lines = ndjson(output.stdout);
		const envelopeIndex = lines.findIndex((l) => "ok" in l);
		const preEnvelope = lines.slice(0, envelopeIndex);
		for (const e of preEnvelope) {
			expect(typeof e.event, JSON.stringify(e)).toBe("string");
			expect(typeof e.phase, JSON.stringify(e)).toBe("string");
		}
		const events: [string, string][] = preEnvelope.map((e) => [e.event, e.phase]);
		const first = (wanted: [string, string]): number => {
			const index = events.findIndex((e) => e[0] === wanted[0] && e[1] === wanted[1]);
			expect(index, `event ${wanted}`).toBeGreaterThanOrEqual(0);
			return index;
		};
		expect(first(["phase", "scan"])).toBeLessThan(first(["phase", "index"]));
		expect(first(["phase", "index"])).toBeLessThan(first(["phase", "commit"]));
		expect(first(["phase", "commit"])).toBeLessThan(first(["count", "commit"]));
		const final = lines[lines.length - 1];
		expect(final.ok, JSON.stringify(final)).toBe(true);
		expect(final.command).toBe("adopt");
		expect(lines.every((l) => l.v === 1)).toBe(true);
	});
});
