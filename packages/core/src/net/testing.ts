import type { CookieJar } from "tough-cookie";
import { type Deadlines, MoodleSession } from "./http";
import { NextcloudShare } from "./nextcloud";

/** Test-only knobs of a `MoodleSession`. Not exported from `index.ts`: production code cannot reach them. */
export interface TestSessionConfig {
	/** Stands in for `https://moodle.vut.cz` (Rust: `session.origin = ...`). */
	origin: string;
	/** Stands in for the FIT website origin. */
	fitOrigin?: string;
	deadlines?: Partial<Deadlines>;
	/** Replaces the system resolver. */
	lookup?: (host: string) => Promise<string[]>;
	/** Rust `fixture_public`: exactly `127.0.0.1` on this one port skips the DNS and public-IP guard. */
	fixturePublicPort?: number;
}

class TestMoodleSession extends MoodleSession {
	constructor(jar: CookieJar, config: TestSessionConfig) {
		super(jar, { deadlines: config.deadlines });
		this.origin = new URL(config.origin).origin;
		if (config.fitOrigin !== undefined) this.fitOrigin = new URL(config.fitOrigin).origin;
		if (config.lookup !== undefined) this.lookup = config.lookup;
		this.fixturePort = config.fixturePublicPort ?? null;
	}
}

export function testSession(jar: CookieJar, config: TestSessionConfig): MoodleSession {
	return new TestMoodleSession(jar, config);
}

class TestShare extends NextcloudShare {
	constructor(token: string, origin: string, signal?: AbortSignal) {
		super(token, signal);
		this.origin = new URL(origin).origin;
	}
}

/** A share client that talks to a local fixture server instead of the FIT Nextcloud. */
export function testShare(token: string, origin: string, signal?: AbortSignal): NextcloudShare {
	return new TestShare(token, origin, signal);
}
