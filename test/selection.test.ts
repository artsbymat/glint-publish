import { describe, expect, it } from "vitest";
import {
	frontmatterDecision,
	isTruthyFlag,
	resolveSelection,
} from "../src/publish/SelectionRules";

const noFilters = { included: [], excluded: [] };

describe("frontmatter flags", () => {
	it("accepts the documented truthy spellings", () => {
		expect(isTruthyFlag(true)).toBe(true);
		expect(isTruthyFlag("true")).toBe(true);
		expect(isTruthyFlag(" YES ")).toBe(true);
		expect(isTruthyFlag("1")).toBe(true);
		expect(isTruthyFlag("published")).toBe(false);
		expect(isTruthyFlag(false)).toBe(false);
	});

	it("gives publish and draft precedence over folder rules", () => {
		expect(frontmatterDecision({ publish: true })).toBe("included");
		expect(frontmatterDecision({ publish: false })).toBe("excluded");
		expect(frontmatterDecision({ draft: true })).toBe("excluded");
		expect(frontmatterDecision({ draft: "yes" })).toBe("excluded");
		expect(frontmatterDecision({ tags: ["a"] })).toBeNull();
		expect(frontmatterDecision(undefined)).toBeNull();
	});
});

describe("selection precedence", () => {
	const filters = { included: ["notes"], excluded: ["notes/private"] };

	it("keeps opted-in notes out of excluded folders", () => {
		expect(resolveSelection("notes/private/a.md", { publish: true }, filters)).toBe("excluded");
	});

	it("keeps draft notes out of included folders", () => {
		expect(resolveSelection("notes/a.md", { draft: true }, filters)).toBe("excluded");
		expect(resolveSelection("notes/a.md", { publish: false }, filters)).toBe("excluded");
	});

	it("lets excluded folders beat included folders", () => {
		expect(resolveSelection("notes/private/a.md", undefined, filters)).toBe("excluded");
	});

	it("includes notes from included folders and leaves the rest as candidates", () => {
		expect(resolveSelection("notes/a.md", undefined, filters)).toBe("included");
		expect(resolveSelection("journal/a.md", undefined, filters)).toBe("candidate");
		expect(resolveSelection("notes/a.md", undefined, noFilters)).toBe("candidate");
	});
});
