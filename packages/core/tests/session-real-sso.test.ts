// Opt-in port of the three `#[ignore]` tests of tests/browser_session.rs: they open a dedicated Chrome window
// and need a student's VUT SSO/MFA login, so they run only with `FPT_REAL_SSO=1` (and the TS CLI built):
//   FPT_REAL_SSO=1 pnpm --filter @fpt/core exec vitest run tests/session-real-sso.test.ts
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { REPO, snapshot } from "../../harness/src/index";
import { BrowserSession } from "../src/net/browser";
import { newLimits } from "../src/net/errors";
import { courseTarget, MoodleSession, verifyCourseDocument } from "../src/net/http";
import { OwnedStage } from "../src/net/stage";
import { addItem, addSubtask, rateTarget, toggleTarget } from "../src/storage/edit";
import { load } from "../src/storage/manifest";
import { refreshProgress } from "../src/storage/progress";

const TS = path.join(REPO, "packages/cli/bin/fit-progress-tracker");
const TMP = "/tmp/opencode";
const COURSE = "https://moodle.vut.cz/course/view.php?id=302503";
const HOUR = 60 * 60 * 1000;

function ownedDir(): string {
	fs.mkdirSync(TMP, { recursive: true });
	return fs.mkdtempSync(path.join(TMP, "fpt-real-sso-"));
}

function validateLocalLinks(root: string): void {
	const realRoot = fs.realpathSync(root);
	for (const [file, bytes] of snapshot(root)) {
		if (!file.endsWith(".md")) continue;
		for (const tail of bytes.toString("utf8").split("](").slice(1)) {
			const target = tail.split(")")[0] as string;
			if (target.startsWith("http") || target.startsWith("#")) continue;
			const at = target.indexOf("#");
			const [pathPart, fragment] = at < 0 ? [target, null] : [target.slice(0, at), target.slice(at + 1)];
			const resolved = fs.realpathSync(path.join(path.dirname(path.join(root, file)), decodeURIComponent(pathPart)));
			expect(resolved.startsWith(realRoot)).toBe(true);
			expect(fs.statSync(resolved).isFile()).toBe(true);
			if (fragment !== null && resolved.endsWith(".md")) expect(fs.readFileSync(resolved, "utf8")).toContain(`id="${fragment}"`);
		}
	}
}

function actualImport(root: string, destination: string, n: number): void {
	console.log(`Real IAL import ${n}/3: complete SSO in the new dedicated Chrome window.`);
	const r = spawnSync(TS, ["--root", root, "import-moodle", "--url", COURSE, "--destination", destination, "--depth", "1"], {
		env: { ...process.env, TMPDIR: TMP },
		encoding: "utf8",
	});
	if (r.status !== 0) throw new Error(`live import failed: ${r.stdout}\n${r.stderr}`);
	expect(r.stdout).toContain("protected_published=");
	expect(r.stdout).not.toContain("protected_published=0 ");
	expect(r.stdout).toContain("failures=0");
}

describe.skipIf(process.env.FPT_REAL_SSO !== "1")("browser_session", () => {
	it("should_prove_real_ial_session", { timeout: HOUR }, async () => {
		const target = courseTarget(COURSE);
		const file = {
			source: {
				id: "moodle:https://moodle.vut.cz:course:302503:cm:712821:file:https://moodle.vut.cz/pluginfile.php/1372005/mod_folder/content/0/01_2026_Uvod_a_slozitost.pdf",
				url: "https://moodle.vut.cz/pluginfile.php/1372005/mod_folder/content/0/01_2026_Uvod_a_slozitost.pdf?forcedownload=1",
			},
			ownerId: "moodle:https://moodle.vut.cz:course:302503:cm:712821",
			label: "IAL lecture PDF",
		};
		const browser = await BrowserSession.login({ startUrl: target.url });
		const profile = browser.profilePath;
		fs.mkdirSync(TMP, { recursive: true });
		const stage = OwnedStage.create(TMP);
		let failure: unknown;
		try {
			const jar = await browser.cookiesFor([target.url, new URL(file.source.url)]);
			const session = new MoodleSession(jar);
			const page = await session.page(target.url);
			verifyCourseDocument(page, target);
			console.log("course=verified");
			const downloaded = await session.download(file, stage, newLimits(1, 512n));
			expect(fs.readFileSync(downloaded.path).subarray(0, 5).toString("latin1")).toBe("%PDF-");
			console.log(`pdf_bytes=${downloaded.bytes} protected=${downloaded.protectedMoodle} protection_warning=${downloaded.protectionWarning !== null}`);
			if (!downloaded.protectedMoodle) throw new Error("protection: not-proven");
		} catch (error) {
			failure = error;
		}
		stage.cleanup();
		await browser.cleanup();
		expect(fs.existsSync(stage.root)).toBe(false);
		expect(fs.existsSync(profile)).toBe(false);
		console.log("cleanup=complete");
		if (failure !== undefined) throw failure;
	});

	it("should_import_and_reimport_real_ial", { timeout: 3 * HOUR }, () => {
		const root = ownedDir();
		const destination = path.join(root, "IAL-subject");
		actualImport(root, destination, 1);
		const manifest = path.join(destination, "IAL.toml");
		const { doc } = load(manifest);
		const rootId = doc.root.table("moodle")?.str("root_artifact_id");
		const note = doc.root.aot("artifacts")?.find((a) => a.str("id") === rootId)?.str("path") as string;
		const annotation = `${fs.readFileSync(path.join(destination, note), "utf8")}\n\nPersonal acceptance annotation.\n`;
		fs.writeFileSync(path.join(destination, note), annotation);
		const item = doc.root.aot("items")?.find((i) => i.str("kind") === "file");
		if (item === undefined) throw new Error("no file item");
		const id = item.str("id") as string;
		const section = item.str("section") as string;
		doc.setValue(item, "personal_tag", "acceptance");
		rateTarget(doc, undefined, id, 7);
		addSubtask(doc, section, id, "Read material", 7);
		toggleTarget(doc, undefined, id);
		const manual = addItem(doc, section, "task", "Personal local task", undefined);
		refreshProgress(doc);
		fs.writeFileSync(manifest, doc.toString().replaceAll("rating = 7", "rating = 7 # personal complexity"));
		actualImport(root, destination, 2);
		expect(fs.readFileSync(path.join(destination, note), "utf8")).toBe(annotation);
		let after = load(manifest).doc;
		const kept = after.root.aot("items")?.find((i) => i.str("id") === id);
		expect(kept?.value("rating")).toBe(7n);
		expect(kept?.str("personal_tag")).toBe("acceptance");
		expect(kept?.aot("subtasks")?.some((t) => t.str("title") === "Read material")).toBe(true);
		expect(after.toString()).toContain("# personal complexity");
		expect(after.root.aot("items")?.some((i) => i.str("id") === manual)).toBe(true);
		const pdf = after.root
			.aot("artifacts")
			?.find((a) => (a.str("source_url") ?? "").includes("01_2026_Uvod_a_slozitost.pdf") && a.has("path"))
			?.str("path") as string;
		const original = fs.readFileSync(path.join(destination, pdf));
		expect(original.subarray(0, 5).toString("latin1")).toBe("%PDF-");
		fs.rmSync(path.join(destination, pdf));
		actualImport(root, destination, 3);
		expect(fs.readFileSync(path.join(destination, pdf))).toEqual(original);
		expect(fs.readFileSync(path.join(destination, note), "utf8")).toBe(annotation);
		validateLocalLinks(destination);
		after = load(manifest).doc;
		const sources = new Set<string>();
		for (const i of after.root.aot("items") ?? []) {
			const source = i.str("source_id");
			if (source === undefined) continue;
			expect(sources.has(source)).toBe(false);
			sources.add(source);
		}
		console.log(`Real live subject verified: ${destination}`);
		console.log("manual state/comments/annotations retained; deleted PDF restored; local targets valid");
	});

	it("should_select_real_ial_into_active_local_semester", { timeout: HOUR }, async () => {
		const root = ownedDir();
		const semester = path.join(root, "2026-2027/summer");
		fs.mkdirSync(semester, { recursive: true });
		console.log("Final picker check: complete SSO in the new Chrome window; the harness selects the current winter term and IAL.");
		const child = spawn(TS, ["--root", root, "import-moodle", "--live", "select", "--semester", "2026-2027/summer"], {
			env: { ...process.env, TMPDIR: TMP },
		});
		let text = "";
		let all = "";
		let errors = "";
		let stage = 0;
		const pickLine = (value: string, match: (title: string) => boolean): string | undefined =>
			value
				.split("\n")
				.map((l) => l.split(". "))
				.find(([n, ...rest]) => /^[0-9]+$/.test(n ?? "") && match(rest.join(". ")))?.[0];
		child.stderr.on("data", (d) => (errors += d));
		child.stdout.on("data", (d) => {
			text += d;
			all += d;
			if (stage === 0 && text.endsWith("Choose Moodle term: ")) {
				const index = pickLine(text, (t) => t.includes("Zimní") && t.includes("2026/2027"));
				if (index === undefined) throw new Error("current winter source term is listed");
				child.stdin.write(`${index}\n`);
				text = "";
				stage = 1;
			} else if (stage === 1 && text.endsWith("Choose one course: ")) {
				const index = pickLine(text, (t) => t.includes("[IAL]"));
				if (index === undefined) throw new Error("IAL is listed in selected term");
				child.stdin.write(`${index}\n`);
				text = "";
				stage = 2;
				child.stdin.end();
			}
		});
		const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
		expect(status, `${all}\n${errors}`).toBe(0);
		expect(stage).toBe(2);
		expect(fs.existsSync(path.join(root, ".fpt.toml"))).toBe(false);
		const folders = fs.readdirSync(semester).map((n) => path.join(semester, n));
		expect(folders.length).toBe(1);
		expect(path.basename(folders[0] as string).startsWith("IAL-")).toBe(true);
		expect(load(path.join(folders[0] as string, "IAL.toml")).doc.root.str("code")).toBe("IAL");
		validateLocalLinks(folders[0] as string);
		console.log(`Real picker verified: ${folders[0]}`);
		console.log("one IAL course; source winter/local summer mismatch preserved; no preference write");
	});
});
