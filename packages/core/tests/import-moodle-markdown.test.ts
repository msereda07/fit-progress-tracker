// Port of tests/moodle_markdown.rs (10 tests, same names). should_phase04_semantic_probe runs its
// production-observable checks literally; the cases that need tests/support/semantic_probe.rs (the
// `pairs` matrix verdicts and the probe-only seams) are asserted against the probe goldens instead.

import * as path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
	cycleSourceLinks,
	fragment,
	relativeLink,
	renderActivity,
	renderCourse,
	resolveLocalFiles,
} from "../src/import/markdown";
import type { Activity, LinkMap } from "../src/import/model";
import { readSavedCourse } from "../src/import/moodle";
import {
	type ContentComparison,
	compareKnown,
	compareLegacy,
	observeNote,
	type Projection,
	projectLegacy,
	type StudyObservation,
} from "../src/import/refresh";
import { utf8 } from "../src/shared/text";
import { newSubject } from "../src/storage/manifest";
import { probeFunctions, qualifyHistory } from "./import-golden-gen";
import { COURSE, canon, collection, type FixtureDir, ORIGIN, readGolden, synActivity } from "./import-golden-support";

const dirs: FixtureDir[] = [];
const fresh = () => {
	const d = collection();
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) d.remove();
});
const none = (): LinkMap => new Map();
const SAME: ContentComparison = { verdict: "Same" };
const CHANGED: ContentComparison = { verdict: "Changed" };
const unknown = (reason: string): ContentComparison => ({ verdict: "Unknown", reason }) as ContentComparison;

it("should_phase04_semantic_probe", () => {
	const counts = [0, 0, 0];
	const failures: string[] = [];
	const check = (name: string, actual: ContentComparison, expected: ContentComparison) => {
		counts[expected.verdict === "Same" ? 0 : expected.verdict === "Changed" ? 1 : 2]++;
		if (canon(actual as never) !== canon(expected as never)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
	};
	const compare = (a: Projection, b: Projection): ContentComparison => {
		if ("known" in a && "known" in b) return compareKnown(a.known, b.known);
		return unknown("unknown" in a ? a.unknown : (b as { unknown: string }).unknown);
	};
	const known = (p: Projection): StudyObservation => {
		if (!("known" in p)) throw new Error(`required complete observation: ${JSON.stringify(p)}`);
		return p.known;
	};
	const input = fresh();
	const course = readSavedCourse(path.join(input.dir, "course.html"), null);
	const activity = course.sections[2]?.activities[1] as Activity;
	const old = renderActivity(activity, "index.md", none());
	const legacy = projectLegacy(utf8(old), "activity", activity.source.id, null);
	const observed = known(observeNote({ activity }, true));
	check("partial activity repeat", compareLegacy(legacy, observed), unknown("LostAttributes"));
	let incoming: Activity = structuredClone(activity);
	incoming.detail_html = incoming.detail_html?.replace("nezasahujte", "neměňte") ?? null;
	const next = renderActivity(incoming, "index.md", none());
	expect(old).not.toBe(next);
	check("first retained assignment text", compareLegacy(legacy, known(observeNote({ activity: incoming }, true))), CHANGED);
	incoming = structuredClone(activity);
	incoming.title = "Organisation rename";
	check("fresh activity generated title", compareKnown(observed, known(observeNote({ activity: incoming }, true))), SAME);
	check("legacy activity title", compareLegacy(legacy, known(observeNote({ activity: incoming }, true))), unknown("LostAttributes"));

	const render = (html: string) => fragment(html, course.source.url, "IAL.md", none());
	expect(render("<pre><code class='language-rust'>a  b\n</code></pre>"), "actual sanitizer drops language").toBe(
		render("<pre><code class='language-python'>a  b\n</code></pre>"),
	);
	expect(render("<h3 id='authored-one'>Study</h3><p>Text</p>"), "actual sanitizer drops authored IDs").toBe(
		render("<h3 id='authored-two'>Study</h3><p>Text</p>"),
	);

	const linkCourse = structuredClone(course);
	linkCourse.sections.length = 1;
	const s0 = linkCourse.sections[0] as (typeof linkCourse.sections)[number];
	s0.summary_html = "";
	s0.activities.length = 1;
	const a = s0.activities[0] as Activity;
	a.kind = "link-only";
	a.title = "Authored";
	a.source.url = "https://external.example/A#one";
	a.inline_html = "";
	a.detail_html = null;
	const labelCourse = structuredClone(linkCourse);
	const labelActivity = labelCourse.sections[0]?.activities[0] as Activity;
	labelActivity.kind = "label";
	labelActivity.inline_html = "<h3><a href='https://external.example/A#one'>Authored</a></h3>";
	const linkOld = renderCourse(linkCourse, "IAL.md", none());
	const labelOld = renderCourse(labelCourse, "IAL.md", none());
	const linkObserved = known(observeNote({ root: linkCourse }, true));
	const labelObserved = known(observeNote({ root: labelCourse }, true));
	expect(linkOld, "reproduction must use an actual byte collision").toBe(labelOld);
	a.title = "Renamed";
	labelActivity.inline_html = "<h3><a href='https://external.example/A#one'>Renamed</a></h3>";
	expect(renderCourse(linkCourse, "IAL.md", none())).toBe(renderCourse(labelCourse, "IAL.md", none()));
	const projection = projectLegacy(utf8(linkOld), "root", course.source.id, null);
	const linkNext = known(observeNote({ root: linkCourse }, true));
	const labelNext = known(observeNote({ root: labelCourse }, true));
	check("actual legacy generated collision", compareLegacy(projection, linkNext), unknown("AmbiguousAuthorship"));
	check("actual legacy authored collision", compareLegacy(projection, labelNext), unknown("AmbiguousAuthorship"));
	check("fresh generated rename", compareKnown(linkObserved, linkNext), SAME);
	check("fresh authored rename", compareKnown(labelObserved, labelNext), CHANGED);
	check("fresh exact repeat", compareKnown(linkObserved, linkObserved), SAME);
	for (const [name, oldObservation, newObservation, expected] of [
		["complete generated history bridge", linkObserved, linkNext, SAME],
		["complete authored history bridge", labelObserved, labelNext, CHANGED],
	] as const) {
		const proof = qualifyHistory(utf8(linkOld), oldObservation, "study-source-v1", "root", "version:1", "root", "version:1");
		if (!("ok" in proof)) throw new Error(`qualify_history: ${proof.err}`);
		const bridge = projectLegacy(utf8(linkOld), "root", course.source.id, proof.ok);
		check(name, compareLegacy(bridge, newObservation), expected);
	}
	const frozen = canon(Object.fromEntries(projection.retained) as never);
	for (const action of ["repeat", "restart", "acknowledge", "bulk acknowledge", "exact history recovery", "source return"]) {
		check(action, compareLegacy(projection, labelNext), unknown("AmbiguousAuthorship"));
		check("known candidate repeat does not qualify success", compareKnown(labelNext, labelNext), SAME);
		expect(projection.complete).toBeNull();
		expect(canon(Object.fromEntries(projection.retained) as never)).toBe(frozen);
	}
	for (const destination of ["https://external.example/B#one", "https://external.example/A#two"]) {
		const changed = structuredClone(linkCourse);
		(changed.sections[0]?.activities[0] as Activity).source.url = destination;
		const n1 = known(observeNote({ root: changed }, true));
		check("retained invariant generated target", compareLegacy(projection, n1), CHANGED);
		check("fresh generated target", compareKnown(linkObserved, n1), CHANGED);
		const changedLabel = structuredClone(labelCourse);
		(changedLabel.sections[0]?.activities[0] as Activity).inline_html = `<h3><a href='${destination}'>Renamed</a></h3>`;
		const n2 = known(observeNote({ root: changedLabel }, true));
		check("retained invariant authored target", compareLegacy(projection, n2), CHANGED);
		check("fresh authored target", compareKnown(labelObserved, n2), CHANGED);
	}

	const selected: Activity = { ...structuredClone(activity), inline_html: "", kind: "page" };
	selected.source.url = "https://moodle.vut.cz/mod/page/view.php?id=712826";
	const observation = (html: string) => observeNote({ activity: { ...selected, detail_html: html } }, true);
	const sharedMap: LinkMap = new Map([
		["https://external.example/A", "retained.md"],
		["https://external.example/B", "retained.md"],
	]);
	const oldTarget = "<a href='https://external.example/A'>Read</a>";
	const newTarget = "<a href='https://external.example/B'>Read</a>";
	expect(fragment(oldTarget, selected.source.url, "index.md", sharedMap)).toBe(fragment(newTarget, selected.source.url, "index.md", sharedMap));
	check("equal localized display retains original targets", compare(observation(oldTarget), observation(newTarget)), CHANGED);
	for (const [name, x, y] of [
		["same-display authored anchor order", "<h3 id='one'>A</h3><h3 id='two'>B</h3>", "<h3 id='two'>A</h3><h3 id='one'>B</h3>"],
		["same-display meaningful cell spans", "<table><tr><td colspan='2'>A</td></tr></table>", "<table><tr><td>A</td></tr></table>"],
	] as const) {
		expect(fragment(x, selected.source.url, "index.md", none())).toBe(fragment(y, selected.source.url, "index.md", none()));
		check(name, compare(observation(x), observation(y)), CHANGED);
	}

	// The `pairs` matrix (moodle_markdown.rs:304-605): literal expectations recorded by semantic_probe.
	const pairs = JSON.parse(readGolden("compare/pairs.json")) as { name: string; a: string; b: string; probe: { verdict: ContentComparison } }[];
	expect(pairs.length).toBe(59);
	for (const p of pairs) {
		const old2 = synActivity(p.a);
		const now2 = synActivity(p.b);
		check(p.name, compare(observeNote({ activity: old2 }, true), observeNote({ activity: now2 }, true)), p.probe.verdict);
	}
	// The probe-only seams of the remaining checks (qualify_history, compare_binary, sidecar budget, legacy bytes).
	const act = synActivity("<p>Synthetic</p>");
	expect(canon(probeFunctions(act, `moodle:${ORIGIN}:course:${COURSE}`, renderActivity(act, "index.md", none())))).toBe(readGolden("probe/functions.json"));

	console.log(`semantic matrix: ${counts[0] + counts[1] + counts[2]} cases: ${counts[0]} Same, ${counts[1]} Changed, ${counts[2]} Unknown`);
	expect(counts.every((n) => n > 0)).toBe(true);
	expect(failures, `COMPATIBILITY GATE FAILED:\n${failures.join("\n")}`).toEqual([]);
});

it("render_should_encode_destinations_from_each_note", () => {
	const target = "Přednášky/Prezentace k přednáškám/a (1)#%.pdf";
	expect(relativeLink("IAL.md", target, null)).toBe(
		"P%C5%99edn%C3%A1%C5%A1ky/Prezentace%20k%20p%C5%99edn%C3%A1%C5%A1k%C3%A1m/a%20%281%29%23%25.pdf",
	);
	expect(relativeLink("Přednášky/Prezentace k přednáškám/index.md", target, null)).toBe("a%20%281%29%23%25.pdf");
	expect(relativeLink("Přednášky/index.md", "IAL-2.md", "cm-712826")).toBe("../IAL-2.md#cm-712826");
	expect(() => relativeLink("IAL.md", "../escape.pdf", null)).toThrow();
});

it("render_should_keep_content_and_remove_chrome", () => {
	const dir = fresh();
	const c = readSavedCourse(path.join(dir.dir, "course.html"), null);
	const md = renderCourse(c, "IAL.md", none());
	expect(
		md.split("\n").some((l) => l.startsWith("1.") && l.slice(2).trimStart().startsWith("Organizační informace")),
		md,
	).toBe(true);
	expect(md).toContain("12. Grafové algoritmy");
	expect(md).toContain("*Půlsemestrální zkouška.*");
	expect(md).toContain("STUDIS");
	expect(md).toContain("https://www.youtube.com/playlist?list=PLZ_Q5Euh9Kd8");
	expect(md).not.toContain("Vybrat aktivitu");
	expect(md).not.toContain("iframe");
	const detail = renderActivity(c.sections[1]?.activities[0] as Activity, "Přednášky/index.md", none());
	expect(detail).toContain("Asymptotická");
	expect(detail).toContain("03_2026_Zasobnik_fronta.pdf");
	expect(detail).not.toContain("Stáhnout složku");
});

it("render_should_localize_verified_maps_and_drop_unsafe_links", () => {
	const map: LinkMap = new Map([["https://moodle.vut.cz/pluginfile.php/a.pdf", "Přednášky/a.pdf"]]);
	const html =
		"<p>Čtěte <em>pozorně</em>: <a href='https://moodle.vut.cz/pluginfile.php/a.pdf?forcedownload=1'>pdf</a><script>bad</script><span class='sr-only'>hidden</span><a href='javascript:evil()'>plain</a><a href='https://example.com/?token=secret'>secret link</a></p>";
	const md = fragment(html, "https://moodle.vut.cz/", "IAL.md", map);
	expect(md, md).toContain("[pdf](P%C5%99edn%C3%A1%C5%A1ky/a.pdf)");
	expect(md).toContain("*pozorně*");
	for (const bad of ["javascript", "secret", "hidden", "bad"]) expect(md, md).not.toContain(bad);
});

it("match_should_use_activity_context_and_preserve_unreferenced_files", () => {
	const dir = fresh();
	dir.write("Přednášky/Samostudium/Opora-IAL-2014-verze-14-N.pdf", "mine");
	const c = readSavedCourse(path.join(dir.dir, "course.html"), null);
	let r = resolveLocalFiles(c, dir.dir, newSubject("IAL", "Algoritmy"));
	expect(r.diagnostics).toEqual([]);
	expect(r.map.size).toBe(6);
	expect([...r.map.values()].every((p) => !p.includes("Opora"))).toBe(true);
	dir.write("Přednášky/Prezentace k přednáškám/duplicate/01_2026_Uvod_a_slozitost.pdf", "different");
	r = resolveLocalFiles(c, dir.dir, newSubject("IAL", "Algoritmy"));
	expect(r.diagnostics.some((d) => d.code === "ambiguous-local-file")).toBe(true);
	expect([...r.map.keys()].every((u) => !u.includes("01_"))).toBe(true);
});

it("render_should_keep_cycle_edges_online_and_localize_acyclic_edges", () => {
	const dir = fresh();
	const c = readSavedCourse(path.join(dir.dir, "course.html"), null);
	const root = c.source.url;
	const first = c.sections[1]?.activities[0] as Activity;
	first.detail_html = `${first.detail_html ?? ""}<a href='${root}'>course</a>`;
	const { blocked, diagnostics } = cycleSourceLinks(c);
	expect(diagnostics.length).toBeGreaterThan(0);
	const target = first.source.url;
	expect(blocked.get(root)?.has(target)).toBe(true);
	expect(blocked.get(target)?.has(root)).toBe(true);
	const map: LinkMap = new Map([
		[target, "activity.md"],
		[(c.sections[2]?.activities[1] as Activity).source.url, "assignment.md"],
	]);
	for (const key of blocked.get(root) ?? []) map.delete(key);
	const md = renderCourse(c, "IAL.md", map);
	expect(md).toContain(target);
	expect(md).toContain("assignment.md");
});

it("render_should_keep_nested_numbered_headings_out_of_topic_lists", () => {
	const md = fragment("<div><div><h3>1. domácí úloha</h3></div></div>", "https://moodle.vut.cz/", "IAL.md", none());
	expect(md.startsWith("### "), md).toBe(true);
	expect(md).not.toContain("1. 1.");
});

it("match_should_disambiguate_folder_listing_subpaths", () => {
	const dir = fresh();
	const c = readSavedCourse(path.join(dir.dir, "course.html"), null);
	dir.write("Domácí úlohy/Zadání_1_domácí_úlohy/download/c201/Makefile", "first");
	dir.write("Domácí úlohy/Zadání_1_domácí_úlohy/download/c203/Makefile", "second");
	const a = c.sections[2]?.activities[1] as Activity;
	a.files.push({
		source: { id: `${a.source.id}:file:make`, url: "https://moodle.vut.cz/pluginfile.php/1372010/mod_folder/content/0/c201/Makefile" },
		owner_id: a.source.id,
		label: "Makefile",
	});
	const r = resolveLocalFiles(c, dir.dir, newSubject("IAL", "Algoritmy"));
	expect(r.diagnostics).toEqual([]);
	expect([...r.map.values()].some((p) => p.endsWith("download/c201/Makefile"))).toBe(true);
});

it("match_should_keep_external_same_basename_link_online", () => {
	const dir = fresh();
	const c = readSavedCourse(path.join(dir.dir, "course.html"), null);
	const a = c.sections[1]?.activities[0] as Activity;
	a.files.push({
		source: { id: `${a.source.id}:file:external`, url: "https://external.example/01_2026_Uvod_a_slozitost.pdf" },
		owner_id: a.source.id,
		label: "external",
	});
	const r = resolveLocalFiles(c, dir.dir, newSubject("IAL", "Algoritmy"));
	expect(r.map.has("https://external.example/01_2026_Uvod_a_slozitost.pdf")).toBe(false);
});

it("render_should_only_localize_fragments_to_emitted_activity_anchor", () => {
	const dir = fresh();
	const c = readSavedCourse(path.join(dir.dir, "course.html"), null);
	const a = c.sections[1]?.activities[0] as Activity;
	const map: LinkMap = new Map([[a.source.url, "activity.md"]]);
	const html = `<a href='${a.source.url}#module-712821'>known</a><a href='${a.source.url}#module-999'>unknown</a>`;
	const md = fragment(html, c.source.url, "IAL.md", map);
	expect(md).toContain("activity.md#cm-712821");
	expect(md).toContain("#module-999");
	expect(renderActivity(a, "activity.md", map)).toContain('id="cm-712821"');
});
