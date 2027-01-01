import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { readSiteFonts, updateSiteFonts, usesLocalFonts } from "../src/site/SiteFonts";

describe("site fonts", () => {
	it("reads aliased font specs and renames a copy with the original weights", () => {
		const source = `configuration:
  theme:
    typography:
      body: &body {name: Inter, weights: [400, 700], includeItalic: true}
      header: *body
`;
		const fonts = readSiteFonts(source);
		const updated = updateSiteFonts(source, { ...fonts, header: "Lora" });
		expect(parse(updated).configuration.theme.typography).toEqual({
			body: { name: "Inter", weights: [400, 700], includeItalic: true },
			header: { name: "Lora", weights: [400, 700], includeItalic: true },
		});
		expect(fonts.header).toBe("Inter");
	});

	it("keeps local fonts editable and uses the catalog for self-hosted Google Fonts", () => {
		const local = "configuration:\n  theme: {fontOrigin: local}\n";
		expect(usesLocalFonts(local)).toBe(true);
		expect(usesLocalFonts("configuration:\n  theme: {cdnCaching: false}\n")).toBe(false);
		expect(usesLocalFonts(local + "  fonts: {fontOrigin: selfHosted}\n")).toBe(false);
		expect(usesLocalFonts(local + "  fonts: {fontOrigin: googleFonts, enabled: false}\n")).toBe(true);
		expect(usesLocalFonts(`plugins:
  - source: '@quartz-community/fonts'
    enabled: true
    options: {fontOrigin: local}
`)).toBe(true);
	});

	it("adds typography overrides without changing other settings", () => {
		const source = "configuration:\n  pageTitle: Notes # Keep this comment\nplugins: {}\n";
		const fonts = readSiteFonts(source);
		expect(updateSiteFonts(source, fonts)).toBe(source);
		const updated = updateSiteFonts(source, { ...fonts, header: " Source Sans 3 " });
		expect(readSiteFonts(updated)).toEqual({ ...fonts, header: "Source Sans 3" });
		expect(parse(updated).configuration.pageTitle).toBe("Notes");
		expect(updated).toContain("# Keep this comment");
	});

	it("edits active legacy font options and preserves font weights", () => {
		const source = `configuration:
  theme:
    typography:
      body: Inter
      code: JetBrains Mono
plugins:
  - source: '@quartz-community/fonts'
    enabled: true
    options:
      body: {name: Lora, weights: [400, 700], includeItalic: true}
`;
		const fonts = readSiteFonts(source);
		expect(fonts.body).toBe("Lora");
		const updated = updateSiteFonts(source, { ...fonts, body: "Literata" });
		expect(parse(updated).plugins[0].options.body).toEqual({
			name: "Literata",
			weights: [400, 700],
			includeItalic: true,
		});
		const reset = updateSiteFonts(updated, { ...fonts, body: "" });
		expect(readSiteFonts(reset)).toEqual({ ...fonts, body: "" });
	});
});
