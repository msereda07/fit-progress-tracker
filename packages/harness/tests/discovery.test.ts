import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { FixtureDir, runCli, type CliOutput } from "../src/index";

class Root {
	readonly dir: FixtureDir;

	constructor(name: string) {
		this.dir = new FixtureDir(`fpt-discovery-${name}`);
		fs.mkdirSync(this.term(), { recursive: true });
	}

	get path(): string {
		return this.dir.path;
	}

	term(): string {
		return path.join(this.dir.path, "2026-2027/winter");
	}

	run(args: readonly string[]): CliOutput {
		return runCli(["--root", this.path, ...args, "--semester", "2026-2027/winter"]);
	}
}

function manifest(dir: string, file: string, code: string): void {
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, file), `code = '${code}'\ntitle = 'T'\n[[items]]\nid = 'one'\ndone = false\n`);
}

describe("discovery", () => {
	it("adopted_folder_is_listed_and_usable", () => {
		const root = new Root("adopted");
		manifest(path.join(root.term(), "Algoritmy"), "IAL.toml", "IAL");
		fs.writeFileSync(path.join(root.term(), "Algoritmy/.fit-state.toml"), "not valid = [\n");
		const list = runCli(["--root", root.path, "--json", "list-subjects", "--semester", "2026-2027/winter"]);
		expect(list.status, list.stderr).toBe(0);
		expect(list.stdout).toContain("IAL");
		for (const command of [
			["rate", "--subject", "IAL", "--item", "one", "--rating", "3"],
			["done", "--subject", "IAL", "--item", "one"],
		]) {
			const output = root.run(command);
			expect(output.status, output.stderr).toBe(0);
		}
		const text = fs.readFileSync(path.join(root.term(), "Algoritmy/IAL.toml"), "utf8");
		expect(text.includes("rating = 3") && text.includes("done = true"), text).toBe(true);
		const created = root.run(["create-subject", "--code", "IAL", "--title", "Again"]);
		expect(created.status).not.toBe(0);
		expect(created.stderr).toContain("subject code already exists");
	});

	it("folder_prefix_disagreeing_with_manifest_is_an_error", () => {
		const root = new Root("prefix");
		manifest(path.join(root.term(), "IZP-Intro"), "IFJ.toml", "IFJ");
		const list = root.run(["list-subjects"]);
		expect(list.status).not.toBe(0);
		expect(list.stderr).toContain("must match");
	});

	it("two_subject_manifests_in_one_folder_are_an_error", () => {
		const root = new Root("two");
		manifest(path.join(root.term(), "Mixed"), "IAL.toml", "IAL");
		manifest(path.join(root.term(), "Mixed"), "IZP.toml", "IZP");
		const list = root.run(["list-subjects"]);
		expect(list.status).not.toBe(0);
		expect(list.stderr.includes("IAL.toml") && list.stderr.includes("IZP.toml"), list.stderr).toBe(true);
	});

	it("duplicate_code_across_folders_is_still_rejected", () => {
		const root = new Root("dup");
		manifest(path.join(root.term(), "Algoritmy"), "IAL.toml", "IAL");
		manifest(path.join(root.term(), "IAL-Other"), "IAL.toml", "IAL");
		const done = root.run(["done", "--subject", "IAL", "--item", "one"]);
		expect(done.status).not.toBe(0);
		expect(done.stderr).toContain("duplicate subject code");
	});
});
