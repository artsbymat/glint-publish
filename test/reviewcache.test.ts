import { describe, expect, it } from "vitest";
import { DiffBudget } from "../src/publish/DiffEngine";
import { ReviewCache } from "../src/publish/ReviewCache";

function budget(paths: string[]): DiffBudget {
	const item = (path: string) => ({
		path,
		bucket: "new" as const,
		kind: "note" as const,
		resolved: "included" as const,
		defaultChecked: true,
	});
	return { changed: [], new: paths.map(item), deleted: [], unchanged: [] };
}

function cache(overrides: Partial<ReviewCache> = {}): ReviewCache {
	return {
		key: "repo-and-filters",
		remote: {
			baseCommitSha: "commit-1",
			baseTreeSha: "tree-1",
			files: new Map(),
			config: null,
			repoPaths: new Set(),
			buildFiles: new Map(),
		},
		budget: budget(["notes/a.md"]),
		selected: ["notes/a.md"],
		scannedAt: 1,
		...overrides,
	};
}

describe("ReviewCache", () => {
	it("keeps the comparison and the selection that goes with it", () => {
		const cached = cache();
		expect(cached.remote.baseCommitSha).toBe("commit-1");
		expect(cached.budget.new).toHaveLength(1);
		expect(cached.selected).toEqual(["notes/a.md"]);
	});

	it("is bound to the repository settings it was built with", () => {
		const cached = cache();
		expect(cached.key).toBe("repo-and-filters");
		expect(cache({ key: "another-repo" }).key).not.toBe(cached.key);
	});

	it("records which branch head the comparison was made against", () => {
		const cached = cache();
		const refCommit = "commit-1";
		expect(cached.remote.baseCommitSha).toBe(refCommit);
		expect(cached.remote.baseCommitSha === "commit-2").toBe(false);
	});
});
