import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildPreviewConfig, readConfigValues } from "../src/site/GlintProject";
import { archiveName, installedVersions, removePrograms, verifyArchive } from "../src/site/LocalGlint";

describe("site preview", () => {
	it("picks the release file for this computer", () => {
		expect(archiveName("v0.1.12", "win32", "x64")).toBe("glint-v0.1.12-x86_64-pc-windows-msvc.zip");
		expect(archiveName("v0.1.12", "darwin", "arm64")).toBe("glint-v0.1.12-aarch64-apple-darwin.tar.gz");
		expect(() => archiveName("v0.1.12", "linux", "ia32")).toThrow("not available");
	});

	it("rejects a version that could change the address or folder", () => {
		for (const version of ["../../x", "v0.1.12/../..", "v1.2.3\n", "latest"]) {
			expect(() => archiveName(version, "linux", "x64")).toThrow("not valid");
		}
	});

	it("accepts only the archive listed in the checksums", () => {
		const bytes = new TextEncoder().encode("program");
		const sha = createHash("sha256").update(bytes).digest("hex");
		expect(() => verifyArchive("glint.zip", bytes, `${"0".repeat(64)}  other.zip\n${sha}  glint.zip\n`)).not.toThrow();
		expect(() => verifyArchive("glint.zip", new Uint8Array([1]), `${sha}  glint.zip\n`)).toThrow("safety check");
		expect(() => verifyArchive("glint.zip", bytes, `${sha}  other.zip\n`)).toThrow("safety check");
		expect(() => verifyArchive("glint.zip", bytes, "")).toThrow("safety check");
	});

	it("removes only downloaded programs", async () => {
		const folder = mkdtempSync(join(tmpdir(), "glint-programs-"));
		try {
			for (const name of ["v0.1.11", "v0.1.12", "preview-1-abc", "other"]) mkdirSync(join(folder, name));
			await removePrograms("v0.1.12", folder);
			expect(readdirSync(folder).sort()).toEqual(["other", "preview-1-abc", "v0.1.12"]);
			await removePrograms(undefined, folder);
			expect(readdirSync(folder).sort()).toEqual(["other", "preview-1-abc"]);
			expect(await installedVersions(join(folder, "missing"))).toEqual([]);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	});

	it("leaves out excluded folders and customization files", () => {
		const text = "configuration:\n  pageTitle: Notes\n  ignorePatterns: [private]\nplugins:\n  graph: true\n";
		const result = buildPreviewConfig(text, ["Drafts [old]", "!later"]);
		expect(readConfigValues(result)?.ignorePatterns).toEqual([
			"private", "Drafts \\[old\\]", "\\!later", "glint.css", "glint.js", "glint-icon.png",
		]);
		expect(result).toContain("graph: true");
		expect(() => buildPreviewConfig("a: [", [])).toThrow("not valid YAML");
	});
});
