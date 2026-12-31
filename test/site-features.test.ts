import { describe, expect, it } from "vitest";
import { buildConfigYaml, readConfigFeatures, updateConfigText } from "../src/site/GlintProject";

const text = buildConfigYaml({ pageTitle: "Notes", baseUrl: "owner.github.io", explicitPublish: false });

describe("site features", () => {
	it("reads the state and falls back to Glint's defaults", () => {
		const states = readConfigFeatures("configuration: {}\nplugins:\n  graph: false\n  search: { layout: { priority: 1 } }\n", "v0.1.12");
		expect(states.get("graph")).toBe(false);
		expect(states.get("search")).toBe(true);
		expect(states.get("explorer")).toBe(true);
		expect(states.get("recent-notes")).toBe(false);
		expect(states.get("obsidian-plugin-excalidraw")).toBe(false);
	});

	it("hides Excalidraw from builds that reject it", () => {
		expect(readConfigFeatures(text, "v0.1.10").has("obsidian-plugin-excalidraw")).toBe(false);
		expect(readConfigFeatures(text, null).has("obsidian-plugin-excalidraw")).toBe(false);
		expect(readConfigFeatures(text, "v0.1.11").has("obsidian-plugin-excalidraw")).toBe(true);
	});

	it("uses the built-in Slides default and can override it", () => {
		expect(readConfigFeatures(text, "v0.1.15").has("slides")).toBe(false);
		expect(readConfigFeatures(text, "v0.1.16").get("slides")).toBe(true);
		const next = updateConfigText(text, { features: new Map([["slides", false]]) });
		expect(readConfigFeatures(next, "v0.1.16").get("slides")).toBe(false);
	});

	it("changes only the enabled state", () => {
		const source = "configuration: {}\nplugins:\n  # keep this\n  graph:\n    enabled: true\n    layout:\n      priority: 25\n  latex: true\n";
		const next = updateConfigText(source, { features: new Map([["graph", false], ["latex", false], ["obsidian-plugin-excalidraw", true]]) });
		expect(next).toBe(source.replace("enabled: true", "enabled: false").replace("latex: true", "latex: false") + "  obsidian-plugin-excalidraw: true\n");
	});

	it("switches entries in the older list format but does not add any", () => {
		const list = "plugins:\n  - source: \"@quartz-community/graph\"\n    enabled: true\n";
		expect([...readConfigFeatures(list, "v0.1.12")]).toEqual([["graph", true]]);
		expect(updateConfigText(list, { features: new Map([["graph", false]]) })).toContain("enabled: false");
		expect(() => updateConfigText(list, { features: new Map([["search", false]]) })).toThrow("does not list the feature");
	});
});
