// Regression for a parity bug found by the differential fuzz: toml_edit 0.25.15 normalizes CRLF
// to LF while parsing, except inside multi-line strings, whose raw text is kept.

import { describe, expect, it } from "vitest";
import { TomlDocument } from "../src/toml/document";

describe("TomlDocument newline handling", () => {
	it("normalizes CRLF to LF outside multi-line strings, like toml_edit", () => {
		const source = "# c\r\ncode = 'IZP' # x\r\nnotes = '''a\r\nb'''\r\ndesc = \"\"\"x\r\ny \\\r\n  z\"\"\" # d\r\ntags = [\r\n  'a',\r\n]\r\n[[items]]\r\nid = 'one'\r\n";
		expect(TomlDocument.parse(source).toString()).toBe(
			"# c\ncode = 'IZP' # x\nnotes = '''a\r\nb'''\ndesc = \"\"\"x\r\ny \\\r\n  z\"\"\" # d\ntags = [\n  'a',\n]\n[[items]]\nid = 'one'\n",
		);
	});

	it("leaves LF-only documents byte for byte", () => {
		const source = "code = 'IZP' # x\n[[items]]\nid = 'one'\n";
		expect(TomlDocument.parse(source).toString()).toBe(source);
	});
});
