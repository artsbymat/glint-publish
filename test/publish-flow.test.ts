import { describe, expect, it } from "vitest";
import { classifyFiles, DiffItem, LocalFile } from "../src/publish/DiffEngine";
import { homepageChanges } from "../src/publish/HomepageChanges";
import { publishPlan } from "../src/publish/PublishPlan";
import { PublishSelection } from "../src/publish/PublishSelection";
import { PublishFileTree, buildTree, tallyTree, updateCheckbox } from "../src/ui/PublishFileTree";

function note(path: string, resolved: LocalFile["resolved"] = "candidate"): LocalFile {
	return { path, resolved, kind: "note", blobSha: "local", size: 1 };
}

const old = { path: "Old.md", blobSha: "live" };
const pending = [old.path, "New.md"];
const both = new Set(pending);
const budget = classifyFiles({ local: pending.map(path => note(path)), remote: [old] });

describe("homepage review", () => {
	it("blocks an incomplete switch, leaving unrelated publishes available", () => {
		const group = homepageChanges(budget, pending, "New.md");
		expect(group.validate(new Set(["New.md"]))).toContain("Old.md");
		expect(group.validate(both)).toBe("");
		expect(group.validate(new Set(["Other.md"]))).toBe("");
	});

	it.each([[], [note("New.md", "excluded")]])("blocks a missing or excluded target", (...files) => {
		const local = [note(old.path), ...files];
		const next = classifyFiles({ local, remote: [old] });
		expect(homepageChanges(next, pending, "New.md").validate(new Set([old.path]))).toContain("unavailable");
	});

	it("keeps the homepage in the first publish", () => {
		const next = classifyFiles({ local: [note("New.md"), note("Other.md")], remote: [] });
		const group = homepageChanges(next, ["New.md"], "New.md", false, true);
		expect(group.validate(new Set(["Other.md"]))).toContain("Include your homepage");
		expect(group.validate(new Set(["New.md", "Other.md"]))).toBe("");
	});

	it("requires explicit removal of a missing previous homepage", () => {
		const next = classifyFiles({ local: [note("New.md")], remote: [old] });
		const group = homepageChanges(next, pending, "New.md");
		expect(group.validate(new Set(["New.md"]))).toContain("Remove from site");
		expect(group.validate(both)).toBe("");
	});

	it("protects an already live replacement and blocks conflicts", () => {
		const next = classifyFiles({ local: [note("New.md")], remote: [old, { path: "New.md", blobSha: "local" }] });
		const group = homepageChanges(next, pending, "New.md");
		expect(group.validate(both)).toContain("Keep");
		expect(group.validate(new Set([old.path]))).toBe("");
		expect(homepageChanges(budget, pending, "New.md", true).validate(both)).toContain("conflicting");
	});
});

describe("selection", () => {
	const image: DiffItem = { ...note("photo.png"), kind: "attachment", bucket: "new", defaultChecked: false };

	it("never converts a selected upload into a removal when filters change", () => {
		const next = classifyFiles({ local: [note(old.path, "excluded"), note("New.md")], remote: [old] });
		const result = new PublishSelection(new Set(pending)).refresh(budget, next);
		expect(result.paths).toEqual(new Set(["New.md"]));
		expect(result.refresh(next, budget).paths).toEqual(new Set(["New.md"]));
	});

	it("applies new folder inclusions and keeps previously unchecked defaults off", () => {
		const next = classifyFiles({ local: [note(old.path), note("New.md", "included")], remote: [old] });
		expect(new PublishSelection().refresh(budget, next).paths).toEqual(new Set(["New.md"]));
	});

	it("requires a new removal decision after the live version changes", () => {
		const previous = classifyFiles({ local: [], remote: [old] });
		const next = classifyFiles({ local: [], remote: [{ ...old, blobSha: "different" }] });
		const selection = new PublishSelection(new Set([old.path]));
		expect(selection.refresh(previous, previous).paths.has(old.path)).toBe(true);
		expect(selection.refresh(previous, next).paths.size).toBe(0);
	});

	it("retains shared attachments until the last reference is deselected", () => {
		const selection = new PublishSelection(new Set(pending));
		for (const path of pending) selection.link(path, image);
		selection.set(old.path, false);
		expect(selection.isReferenced(image.path)).toBe(true);
		selection.set("New.md", false);
		expect(selection.paths.size).toBe(0);
	});

	it("preserves attachment opt-outs on refresh", () => {
		const selection = new PublishSelection(new Set(pending));
		selection.link(old.path, image);
		selection.set(image.path, false);
		expect(selection.refresh(budget, budget).link(old.path, image)).toBe(false);
	});
});

describe("confirmation", () => {
	it("distinguishes uploads, removals and mixed commits", () => {
		const removed = classifyFiles({ local: [note("Same.md")], remote: [old, { path: "Same.md", blobSha: "local" }] });
		const removals = [...removed.deleted, ...removed.unchanged];
		expect(publishPlan(budget.new).action).toBe("Publish 1 file");
		expect(publishPlan(removals).action).toBe("Remove 2 files from site");
		expect(publishPlan([...budget.changed, ...removals])).toMatchObject({ action: "Publish 1 · Remove 2" });
	});
});

describe("file tree", () => {
	it("keeps search folds separate and counts nested selections", () => {
		const tree = new PublishFileTree();
		tree.collapsed.add("new");
		tree.setSearch("NEW");
		expect(tree.collapsed.size).toBe(0);
		expect(tree.filterItems([...budget.new, ...budget.changed])).toEqual(budget.new);
		tree.setSearch("");
		expect(tree.collapsed.has("new")).toBe(true);
		const nested = classifyFiles({ local: [note("a/b.md"), note("a/c.md")], remote: [] });
		expect(tallyTree(buildTree(nested.new), new Set(["a/b.md"]))).toEqual({ selected: 1, total: 2 });
	});

	it("lists only selected files and keeps deselected ones until the view closes", () => {
		const tree = new PublishFileTree();
		const items = [...budget.new, ...budget.changed];
		tree.collapsed.add("new");
		tree.setSelectedOnly(true);
		tree.keepSelected(new Set(["New.md"]));
		expect(tree.collapsed.size).toBe(0);
		expect(tree.filterItems(items)).toEqual(budget.new);
		tree.keepSelected(new Set());
		expect(tree.filterItems(items)).toEqual(budget.new);
		tree.setSearch("old");
		expect(tree.filterItems(items)).toEqual([]);
		tree.setSearch("");
		tree.setSelectedOnly(false);
		expect(tree.filterItems(items)).toEqual(items);
		expect(tree.collapsed.has("new")).toBe(true);
	});

	it("keeps partial checkbox styling and aria state synchronized", () => {
		const states = new Map<string, boolean | string>();
		const button = {
			toggleClass: (name: string, value: boolean) => states.set(name, value),
			setAttribute: (name: string, value: string) => states.set(name, value),
		} as unknown as HTMLButtonElement;
		updateCheckbox(button, 1, 2);
		expect(states.get("aria-checked")).toBe("mixed");
		expect(states.get("is-partial")).toBe(true);
		updateCheckbox(button, 2, 2);
		expect(states.get("aria-checked")).toBe("true");
		expect(states.get("is-partial")).toBe(false);
	});
});
