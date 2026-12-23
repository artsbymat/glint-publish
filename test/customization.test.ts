import { describe, expect, it } from "vitest";
import type { Vault } from "obsidian";
import type { GitHubApi } from "../src/github/GitHubApi";
import { destination, scanAssets, validateIcon } from "../src/site/Customization";
import { fetchRemoteContent } from "../src/site/RemoteTree";
import { classifyFiles, defaultSelection } from "../src/publish/DiffEngine";
import { PublishSelection } from "../src/publish/PublishSelection";

function remote(paths: string[]) {
	const api = {
		getBranch: () => ({ commit: { sha: "head", commit: { tree: { sha: "root" } } } }),
		getTree: () => ({ tree: paths.map(path => ({ type: "blob", path, sha: "old" })) }),
	} as unknown as GitHubApi;
	return fetchRemoteContent(api, "owner", "repo", "main", "notes", true);
}

describe("Site customization", () => {
	it("finds hidden root files, keeps scripts opt-in and maps changes outside notes", async () => {
		const vault = { adapter: {
			exists: (path: string) => ["glint.js", "glint.css", "other.js"].includes(path),
			readBinary: () => new TextEncoder().encode("local").buffer,
		} } as unknown as Vault;
		const local = await scanAssets(vault);
		const tree = await remote(["assets/scripts/glint.js", "assets/images/icon.png", "assets/styles/manual.css"]);
		const budget = classifyFiles({ local, remote: tree.files.values(), referenced: ["glint.js"] });
		expect(budget.new.map(i => i.path)).toEqual(["glint.css"]);
		expect(budget.changed.map(i => i.path)).toEqual(["glint.js"]);
		expect(budget.deleted.map(i => i.path)).toEqual(["glint-icon.png"]);
		expect(defaultSelection(budget).size).toBe(0);
		const selection = new PublishSelection(new Set(["note.md"]));
		expect(selection.link("note.md", budget.changed[0]!)).toBe(false);
		expect(destination("notes", budget.deleted[0]!.path)).toBe("assets/images/icon.png");
		expect(destination("notes", "glint.css")).toBe("assets/styles/glint.css");
		expect(destination("notes", "glint.js")).toBe("assets/scripts/glint.js");
		expect(destination("notes", "nested/glint.js")).toBe("notes/nested/glint.js");
		expect(classifyFiles({local, remote:local}).unchanged).toHaveLength(2);
	});

	it("rejects ambiguous content paths and invalid PNG data", async () => {
		await expect(remote(["notes/glint.css"])).rejects.toThrow("reserved");
		await expect(validateIcon(new Uint8Array([1,2,3]))).rejects.toThrow("PNG");
	});
});
