import { describe, expect, it } from "vitest";
import { HOME, inspectNote } from "../src/site/Homepage";

describe("Start here", () => {
	it("keeps the body and line endings intact", () => {
		const body = "\uFEFF# Note\r\n\r\n---\r\nbody  ";
		expect(inspectNote(body).change(HOME)).toBe("\uFEFF---\r\npermalink: /index\r\n---\r\n" + body.slice(1));
	});
	it("inserts and removes only the new property", () => {
		const original = "---\r\n# comment\r\ntitle: 'A'  \r\n---\r\nhello";
		const changed = inspectNote(original).change(HOME);
		expect(changed).toBe(original.replace("# comment", "permalink: /index\r\n# comment"));
		expect(inspectNote(changed).change(null)).toBe(original);
	});
	it("keeps comments, whitespace and nested fields", () => {
		const original = "---\nmeta:\n  permalink: x\npermalink:  '/old' # keep\n---\nbody";
		const changed = inspectNote(original).change(HOME);
		expect(changed).toBe(original.replace("'/old'", HOME));
		expect(inspectNote(changed).change("/old")).toBe(original.replace("'/old'", '"/old"'));
	});
	it("marks a new note for publishing and preserves other properties", () => {
		const body = "\uFEFF# Note\r\n\r\nBody";
		const marked = inspectNote(body).markForPublish();
		expect(marked).toBe("\uFEFF---\r\npublish: true\r\n---\r\n" + body.slice(1));
		expect(inspectNote(marked).markForPublish()).toBe(marked);
		const existing = "---\n# title comment\ntitle: Test\ntags: [one, two]\n---\nBody";
		expect(inspectNote(existing).markForPublish()).toBe(existing.replace("\n---\nBody", "\npublish: true\n---\nBody"));
	});
	it("rejects malformed and ambiguous frontmatter", () => {
		expect(() => inspectNote("---\ntitle: [\n---\n")).toThrow();
		expect(() => inspectNote("---\npermalink: a\npermalink: b\n---")).toThrow();
		expect(() => inspectNote("---\ntitle: A")).toThrow();
	});
});
