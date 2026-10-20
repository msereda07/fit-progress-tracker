import { describe, expect, it } from "vitest";
import { TomlDocument } from "../src/toml/document";

describe("TomlDocument.parse errors", () => {
	it("reports line and column like toml_edit, also at end of input", () => {
		expect(() => TomlDocument.parse("code = 'IZP'\ntitle = [\n")).toThrow(/TOML parse error at line 2, column 10\b/);
		expect(() => TomlDocument.parse("a = 1\nb = =\n")).toThrow(/at line 2, column \d+/);
	});
});
