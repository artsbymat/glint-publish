import { describe, expect, it } from "vitest";
import { buildTextDiff, looksBinary } from "../src/publish/TextDiff";

describe("text diff", () => {
	it("reports nothing when the versions match", () => {
		const diff = buildTextDiff("a\nb\n", "a\nb\n");
		expect(diff.rows).toEqual([]);
		expect(diff.added).toBe(0);
		expect(diff.removed).toBe(0);
	});

	it("marks added and removed lines with their line numbers", () => {
		const diff = buildTextDiff("old\nkeep\n", "new\nkeep\nmore\n");
		expect(diff.removed).toBe(1);
		expect(diff.added).toBe(2);
		expect(diff.rows.map((row) => [row.kind, row.oldLine, row.newLine, row.text])).toEqual([
			["removed", 1, null, "old"],
			["added", null, 1, "new"],
			["context", 2, 2, "keep"],
			["added", null, 3, "more"],
		]);
	});

	it("treats a new file as entirely added", () => {
		const diff = buildTextDiff("", "# Title\nBody\n");
		expect(diff.removed).toBe(0);
		expect(diff.added).toBe(2);
		expect(diff.rows.every((row) => row.kind === "added")).toBe(true);
	});

	it("treats a deleted file as entirely removed", () => {
		const diff = buildTextDiff("gone\n", "");
		expect(diff.removed).toBe(1);
		expect(diff.added).toBe(0);
	});

	it("stops at the row limit and says so", () => {
		const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`).join("\n");
		const diff = buildTextDiff("", lines, 5);
		expect(diff.rows).toHaveLength(5);
		expect(diff.truncated).toBe(true);
	});

	it("does not truncate a diff that fits", () => {
		const diff = buildTextDiff("", "a\nb\n", 10);
		expect(diff.truncated).toBe(false);
	});
});

describe("binary detection", () => {
	it("finds NUL bytes", () => {
		expect(looksBinary(new Uint8Array([65, 0, 66]))).toBe(true);
		expect(looksBinary(new TextEncoder().encode("plain text"))).toBe(false);
	});
});
