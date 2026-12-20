import { describe, expect, it } from "vitest";
import {
	classifyLinkedPaths,
	extractLinkTargets,
	resolveLinkPath,
} from "../src/publish/LinkResolver";

describe("link extraction", () => {
	it("reads wikilinks, embeds, and markdown links", () => {
		const content = [
			"See [[Note|alias]] and [[Folder/Other#Heading]].",
			"![[image.png]]",
			"[markdown](notes/Page.md \"title\")",
			"![image](assets/photo%20one.jpg)",
			"[external](https://example.com) [mail](mailto:a@b.c)",
			"[anchor](#heading)",
		].join("\n");
		expect(extractLinkTargets(content)).toEqual([
			"Note",
			"Folder/Other",
			"image.png",
			"notes/Page.md",
			"assets/photo%20one.jpg",
		]);
	});

	it("ignores empty links", () => {
		expect(extractLinkTargets("[[#only-heading]] [x]()")).toEqual([]);
	});
});

describe("link resolution", () => {
	const vaultPaths = ["notes/a.md", "notes/b.md", "assets/photo one.jpg", "deck.canvas"];

	it("resolves relative targets first", () => {
		expect(resolveLinkPath("b", "notes/a.md", vaultPaths)).toBe("notes/b.md");
	});

	it("falls back to the shortest suffix match", () => {
		expect(resolveLinkPath("deck", "elsewhere/a.md", vaultPaths)).toBe("deck.canvas");
		expect(resolveLinkPath("assets/photo%20one.jpg", "elsewhere/a.md", vaultPaths)).toBe(
			"assets/photo one.jpg",
		);
	});

	it("returns null when nothing matches", () => {
		expect(resolveLinkPath("missing", "notes/a.md", vaultPaths)).toBeNull();
		expect(resolveLinkPath("", "notes/a.md", vaultPaths)).toBeNull();
	});
});

describe("linked path classification", () => {
	it("separates notes from attachments", () => {
		expect(classifyLinkedPaths(["a.md", "b.canvas", "c.base", "d.png"])).toEqual({
			notes: ["a.md", "b.canvas", "c.base"],
			attachments: ["d.png"],
		});
	});
});
