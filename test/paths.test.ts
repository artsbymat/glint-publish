import { describe, expect, it } from "vitest";
import {
	ancestorFolders,
	defaultBaseUrl,
	isDotPath,
	isInFolder,
	isNotePath,
	normalizeBaseUrl,
	publishUrl,
	sanitizeRepoName,
	toRepoPath,
	toVaultPath,
} from "../src/utils/paths";

describe("repo and vault paths", () => {
	it("maps vault paths into the content folder", () => {
		expect(toRepoPath("content", "notes/a.md")).toBe("content/notes/a.md");
		expect(toRepoPath("/content/", "/notes/a.md")).toBe("content/notes/a.md");
		expect(toRepoPath("", "notes/a.md")).toBe("notes/a.md");
	});

	it("maps content files back to vault paths and ignores the rest", () => {
		expect(toVaultPath("content", "content/notes/a.md")).toBe("notes/a.md");
		expect(toVaultPath("content", "content")).toBeNull();
		expect(toVaultPath("content", "scripts/build-site.sh")).toBeNull();
		expect(toVaultPath("", "notes/a.md")).toBe("notes/a.md");
	});

	it("recognises note extensions from the repository contract", () => {
		expect(isNotePath("a.md")).toBe(true);
		expect(isNotePath("a.canvas")).toBe(true);
		expect(isNotePath("a.base")).toBe(true);
		expect(isNotePath("image.PNG")).toBe(false);
	});
});

describe("folder matching", () => {
	it("matches a folder and its descendants, ignoring case", () => {
		expect(isInFolder("Private/a.md", "private")).toBe(true);
		expect(isInFolder("Private", "private")).toBe(true);
		expect(isInFolder("Privateer/a.md", "private")).toBe(false);
		expect(isInFolder("notes/a.md", "")).toBe(false);
	});

	it("detects dot paths everywhere in a path", () => {
		expect(isDotPath(".obsidian/app.json")).toBe(true);
		expect(isDotPath("notes/.hidden/a.md")).toBe(true);
		expect(isDotPath("notes/a.md")).toBe(false);
	});
});

describe("site URLs", () => {
	it("uses the account domain for user sites and a subpath otherwise", () => {
		expect(defaultBaseUrl("Artsbymat", "glint")).toBe("artsbymat.github.io/glint");
		expect(defaultBaseUrl("artsbymat", "artsbymat.github.io")).toBe("artsbymat.github.io");
	});

	it("normalises valid base URLs", () => {
		expect(normalizeBaseUrl("https://artsbymat.github.io/glint/")).toBe(
			"artsbymat.github.io/glint",
		);
		expect(normalizeBaseUrl("  example.com  ")).toBe("example.com");
		expect(normalizeBaseUrl("")).toBeNull();
		expect(normalizeBaseUrl("not a host")).toBeNull();
		expect(normalizeBaseUrl("localhost:8080")).toBeNull();
	});

	it("builds publish URLs with the same slug rules as the build", () => {
		expect(publishUrl("artsbymat.github.io/glint", "notes/My note.md")).toBe(
			"https://artsbymat.github.io/glint/notes/my-note",
		);
		expect(publishUrl("artsbymat.github.io/glint", "index.md")).toBe(
			"https://artsbymat.github.io/glint/",
		);
		expect(publishUrl("artsbymat.github.io/glint", "notes/index.md")).toBe(
			"https://artsbymat.github.io/glint/notes/",
		);
		expect(publishUrl("artsbymat.github.io/glint", "assets/Photo One.png")).toBe(
			"https://artsbymat.github.io/glint/assets/photo-one.png",
		);
		expect(publishUrl("artsbymat.github.io/glint", "notes/note/note.md")).toBe(
			"https://artsbymat.github.io/glint/notes/note/",
		);
		expect(publishUrl("artsbymat.github.io/glint", "notes/_index.md")).toBe(
			"https://artsbymat.github.io/glint/notes/",
		);
		expect(publishUrl(undefined, "notes/a.md")).toBeNull();
	});
});

describe("repository names", () => {
	it("derives a safe repository slug from the vault name", () => {
		expect(sanitizeRepoName("My Notes!")).toBe("my-notes");
		expect(sanitizeRepoName("  ...  ")).toBe("glint-site");
		expect(sanitizeRepoName("Already_ok.name")).toBe("already_ok.name");
	});
});

describe("ancestor folders", () => {
	it("lists every folder above a file, outermost first", () => {
		expect(ancestorFolders("assets/diagram.svg")).toEqual(["assets"]);
		expect(ancestorFolders("notes/deep/a.md")).toEqual(["notes", "notes/deep"]);
	});

	it("returns nothing for a file at the vault root", () => {
		expect(ancestorFolders("Coba.md")).toEqual([]);
		expect(ancestorFolders("/a.md")).toEqual([]);
		expect(ancestorFolders("")).toEqual([]);
	});
});
