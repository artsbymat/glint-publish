import { pendingHomepageUploads } from "../src/publish/HomepageChanges";
import { describe, expect, it } from "vitest";
import {
	LocalFile,
	RemoteFile,
	bucketTotal,
	classifyFiles,
	defaultSelection,
	findItem,
	hasPath,
	selectionSummary,
} from "../src/publish/DiffEngine";

function local(
	path: string,
	sha: string,
	options: Partial<LocalFile> = {},
): LocalFile {
	return {
		path,
		kind: path.endsWith(".md") ? "note" : "attachment",
		blobSha: sha,
		size: 10,
		resolved: "candidate",
		...options,
	};
}

function remote(path: string, sha: string): RemoteFile {
	return { path, blobSha: sha };
}

describe("file classification", () => {
	it("pairs homepage edits without selecting removals or unrelated quick publishes", () => {
		const budget = classifyFiles({
			local: [local("Start.md", "a"), local("Old.md", "b"), local("Same.md", "c")],
			remote: [remote("Old.md", "before"), remote("Missing.md", "gone"), remote("Same.md", "c")],
		});
		const pending = ["Start.md", "Old.md", "Missing.md", "Same.md"];
		expect(pendingHomepageUploads(budget, pending)).toEqual(["Start.md", "Old.md"]);
		expect(pendingHomepageUploads(budget, pending, "Start.md")).toEqual(["Start.md", "Old.md"]);
		expect(pendingHomepageUploads(budget, pending, "Another.md")).toEqual([]);
	});

	it("classifies new, changed, unchanged, and deleted files", () => {
		const budget = classifyFiles({
			local: [
				local("new.md", "a", { resolved: "included" }),
				local("changed.md", "b"),
				local("same.md", "c"),
				local("image.png", "d"),
			],
			remote: [
				remote("changed.md", "old-b"),
				remote("same.md", "c"),
				remote("gone.md", "old-gone"),
			],
			referenced: ["image.png"],
		});

		expect(budget.new.map((item) => item.path)).toEqual(["image.png", "new.md"]);
		expect(budget.new.find((item) => item.path === "new.md")?.defaultChecked).toBe(true);
		expect(budget.new.find((item) => item.path === "image.png")?.defaultChecked).toBe(false);
		expect(budget.changed.map((item) => item.path)).toEqual(["changed.md"]);
		expect(budget.changed[0]?.defaultChecked).toBe(true);
		expect(budget.changed[0]?.remoteSha).toBe("old-b");
		expect(budget.unchanged.map((item) => item.path)).toEqual(["same.md"]);
		expect(budget.unchanged[0]?.defaultChecked).toBe(false);
		expect(budget.deleted.map((item) => item.path)).toEqual(["gone.md"]);
		expect(budget.deleted[0]?.defaultChecked).toBe(false);
	});

	it("turns excluded local files with live copies into deletion candidates", () => {
		const budget = classifyFiles({
			local: [local("private/a.md", "x", { resolved: "excluded" })],
			remote: [remote("private/a.md", "old")],
		});
		expect(budget.deleted).toHaveLength(1);
		expect(budget.deleted[0]?.reason).toBe("Excluded locally");
		expect(budget.deleted[0]?.defaultChecked).toBe(false);
	});

	it("hides unreferenced attachments that are not live yet", () => {
		const budget = classifyFiles({
			local: [local("loose.png", "x"), local("used.png", "y")],
			remote: [],
			referenced: ["used.png"],
		});
		expect(bucketTotal(budget)).toBe(1);
		expect(budget.new[0]?.path).toBe("used.png");
	});
});

describe("selection helpers", () => {
	const budget = classifyFiles({
		local: [
			local("a.md", "a", { resolved: "included" }),
			local("b.md", "b"),
			local("c.md", "c", { resolved: "excluded" }),
		],
		remote: [remote("b.md", "old"), remote("c.md", "old")],
	});

	it("selects changed and included files by default", () => {
		expect([...defaultSelection(budget)]).toEqual(["b.md", "a.md"]);
	});

	it("looks files up and reports relative counts", () => {
		expect(hasPath(budget, "b.md")).toBe(true);
		expect(findItem(budget, "missing.md")).toBeUndefined();
		expect(selectionSummary(budget, new Set(["a.md", "not-in-budget"]))).toBe(
			`1/${bucketTotal(budget)} selected`,
		);
	});
});
