import { existsSync } from "fs";
import { mkdir, readFile, writeFile } from "fs/promises";
import { join, resolve } from "path";

// The fixtures live in the crate's tests/, above the plugin. Walk up from here (the plugin dir may be
// reachable through a symlink, so a fixed ../.. is not reliable).
function findFixtures(): string {
	let dir = __dirname;
	for (;;) {
		const candidate = join(dir, "tests", "fixtures", "moodle");
		if (existsSync(join(candidate, "ial-course.html"))) return candidate;
		const parent = join(dir, "..");
		if (parent === dir) throw new Error("tests/fixtures/moodle not found above " + __dirname);
		dir = parent;
	}
}
const FIXTURES = findFixtures();

/** CLI the integration tests spawn: the TS CLI by default (needs `pnpm --filter fit-progress-tracker build`); FPT_BIN selects another, e.g. the Rust one. */
export const FPT_BIN = process.env.FPT_BIN ?? resolve(__dirname, "../../packages/cli/bin/fit-progress-tracker");
export const SEMESTER = "2026-2027/winter";

export async function put(base: string, relative: string, content: string): Promise<void> {
	const target = join(base, relative);
	await mkdir(join(target, ".."), { recursive: true });
	await writeFile(target, content);
}

/** Same layout as tests/support/mod.rs collection(): a saved Moodle course with sections and PDFs. */
export async function saveCollection(base: string): Promise<string> {
	const fixture = (name: string) => readFile(join(FIXTURES, name), "utf8");
	await put(base, "course.html", await fixture("ial-course.html"));
	await put(base, "Přednášky/section.html", await fixture("ial-section.html"));
	await put(base, "Přednášky/Prezentace k přednáškám/activity.html", await fixture("ial-presentations.html"));
	await put(base, "Domácí úlohy/Zadání_1_domácí_úlohy/activity.html", await fixture("ial-assignment.html"));
	for (const name of ["01_2026_Uvod_a_slozitost.pdf", "02_2026_ADT_seznamy.pdf", "03_2026_Zasobnik_fronta.pdf"]) {
		await put(base, `Přednášky/Prezentace k přednáškám/${name}`, `%PDF-1.4\n${name}\n`);
	}
	return join(base, "course.html");
}
