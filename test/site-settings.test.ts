import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILD_SCRIPT_PATH, WORKFLOW_PATH } from "../src/constants";
import { GitHubApi } from "../src/github/GitHubApi";
import { commitFiles } from "../src/publish/Publisher";
import { buildDeployWorkflow, buildSiteScript } from "../src/site/GlintProject";
import { SiteSettingsService } from "../src/site/SiteSettingsService";

vi.mock("../src/publish/Publisher", () => ({ commitFiles: vi.fn() }));

const repo = { owner: "owner", name: "notes", branch: "main", contentFolder: "content" };

function service(current: string, latest: string, workflow = buildDeployWorkflow("main", "content", true, current), pinned = false) {
	const api = {
		getLatestGlintVersion: vi.fn().mockResolvedValue(latest),
		getBranch: vi.fn().mockResolvedValue({ commit: { sha: "head", commit: { tree: { sha: "tree" } } } }),
		getTree: vi.fn().mockResolvedValue({
			tree: [BUILD_SCRIPT_PATH, WORKFLOW_PATH, ...(pinned ? [".glint-version"] : [])].map((path) => ({ path, sha: path, type: "blob" })),
		}),
		getBlob: vi.fn((_owner: string, _repo: string, sha: string) => Promise.resolve({
			content: sha === ".glint-version" ? current + "\n" :
				sha === BUILD_SCRIPT_PATH ? buildSiteScript(pinned ? undefined : current) : workflow,
		})),
	} as unknown as GitHubApi;
	return new SiteSettingsService(api);
}

describe("Glint version upgrades", () => {
	beforeEach(() => vi.clearAllMocks());

	it("updates the executable script and workflow cache together", async () => {
		vi.mocked(commitFiles).mockResolvedValue({ commitSha: "upgraded", uploaded: 2, deleted: 0 });
		const settings = service("v0.1.6", "v0.1.10");

		expect((await settings.inspectBuildVersion(repo)).targetVersion).toBe("v0.1.10");
		await expect(settings.upgradeBuildVersion(repo, "head", "v0.1.10")).resolves.toBe("upgraded");

		const files = vi.mocked(commitFiles).mock.calls[0]?.[1].upserts;
		expect(files?.map(({ repoPath, bytes, executable }) => [repoPath, new TextDecoder().decode(bytes), executable])).toEqual([
			[WORKFLOW_PATH, buildDeployWorkflow("main", "content"), undefined],
			[BUILD_SCRIPT_PATH, buildSiteScript(), true],
			[".glint-version", "v0.1.10\n", undefined],
		]);
	});

	it("updates only the pin after migration", async () => {
		vi.mocked(commitFiles).mockResolvedValue({ commitSha: "updated", uploaded: 1, deleted: 0 });
		const settings = service("v0.1.10", "v0.2.0", buildDeployWorkflow("main", "content"), true);
		await settings.upgradeBuildVersion(repo, "head", "v0.2.0");
		expect(vi.mocked(commitFiles).mock.calls[0]?.[1].upserts).toEqual([
			{ repoPath: ".glint-version", bytes: new TextEncoder().encode("v0.2.0\n") },
		]);
	});

	it("enables incremental builds on an older standard workflow", async () => {
		const settings = service("v0.1.7", "v0.1.7", buildDeployWorkflow("main", "content", false));

		expect((await settings.inspectBuildVersion(repo)).targetVersion).toBe("v0.1.7");
	});

	it("leaves a newer pin and a customized workflow in place", async () => {
		expect((await service("v0.1.10", "v0.1.7").inspectBuildVersion(repo)).targetVersion).toBeUndefined();
		const workflow = buildDeployWorkflow("main", "content", true, "v0.1.6") + "# Custom workflow\n";
		expect((await service("v0.1.6", "v0.1.7", workflow).inspectBuildVersion(repo)).targetVersion).toBeUndefined();
	});

	it("requires a fresh review if the branch or release changed", async () => {
		const settings = service("v0.1.6", "v0.1.8");
		await expect(settings.upgradeBuildVersion(repo, "old-head", "v0.1.8")).rejects.toThrow("Check for upgrades again");
		await expect(settings.upgradeBuildVersion(repo, "head", "v0.1.7")).rejects.toThrow("Check for upgrades again");
		expect(commitFiles).not.toHaveBeenCalled();
	});
});

describe("saving site features", () => {
	beforeEach(() => vi.clearAllMocks());

	it("does not commit a feature the pinned Glint version rejects", async () => {
		const api = {
			getBranch: vi.fn().mockResolvedValue({ commit: { sha: "head", commit: { tree: { sha: "tree" } } } }),
			getTree: vi.fn().mockResolvedValue({ tree: ["glint.config.yaml", ".glint-version"].map(path => ({ path, sha: path, type: "blob" })) }),
			getBlob: vi.fn((_owner: string, _repo: string, sha: string) => Promise.resolve({
				content: sha === ".glint-version" ? "v0.1.10\n" : "configuration: {}\nplugins:\n  graph: true\n",
			})),
		} as unknown as GitHubApi;
		vi.mocked(commitFiles).mockResolvedValue({ commitSha: "saved", uploaded: 1, deleted: 0 });
		const settings = new SiteSettingsService(api);
		await expect(settings.save(repo, { features: new Map([["obsidian-plugin-excalidraw", true]]) })).rejects.toThrow("needs Glint v0.1.11");
		expect(commitFiles).not.toHaveBeenCalled();
		await expect(settings.save(repo, { features: new Map([["graph", false]]) })).resolves.toBe("saved");
		const bytes = vi.mocked(commitFiles).mock.calls[0]?.[1].upserts[0]?.bytes;
		expect(new TextDecoder().decode(bytes)).toBe("configuration: {}\nplugins:\n  graph: false\n");
	});
});
