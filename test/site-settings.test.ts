import { describe, expect, it, vi } from "vitest";
import { BUILD_SCRIPT_PATH, CONFIG_PATH, WORKFLOW_PATH } from "../src/constants";
import { GitHubApi } from "../src/github/GitHubApi";
import { buildDeployWorkflow, buildSiteScript } from "../src/site/GlintProject";
import { SiteSettingsService } from "../src/site/SiteSettingsService";

const repo = { owner: "owner", name: "notes", branch: "main", contentFolder: "content" };

function service(current: string, latest: string, workflow = buildDeployWorkflow("main", "content", true, current), pinned = false, config = "configuration: {}\nplugins:\n  graph: true\n") {
	const api = {
		getLatestGlintVersion: vi.fn().mockResolvedValue(latest),
		getBranch: vi.fn().mockResolvedValue({ commit: { sha: "head", commit: { tree: { sha: "tree" } } } }),
		getTree: vi.fn().mockResolvedValue({
			tree: [BUILD_SCRIPT_PATH, WORKFLOW_PATH, CONFIG_PATH, ...(pinned ? [".glint-version"] : [])].map((path) => ({ path, sha: path, type: "blob" })),
		}),
		getBlob: vi.fn((_owner: string, _repo: string, sha: string) => Promise.resolve({
			content: sha === CONFIG_PATH ? config : sha === ".glint-version" ? current + "\n" :
				sha === BUILD_SCRIPT_PATH ? buildSiteScript(pinned ? undefined : current) : workflow,
		})),
	} as unknown as GitHubApi;
	return new SiteSettingsService(api);
}

describe("Glint version upgrades", () => {
	it("prepares the executable script, workflow and pin together", async () => {
		const settings = service("v0.1.6", "v0.1.10");
		const build = await settings.inspectBuildVersion(repo);
		expect(build.targetVersion).toBe("v0.1.10");
		const { upserts } = await settings.prepareChanges(repo, build.remote, { upgrade: build.targetVersion });
		expect(upserts.slice(1).map(({ repoPath, bytes, executable }) => [repoPath, new TextDecoder().decode(bytes), executable])).toEqual([
			[WORKFLOW_PATH, buildDeployWorkflow("main", "content"), undefined],
			[BUILD_SCRIPT_PATH, buildSiteScript(), true],
			[".glint-version", "v0.1.10\n", undefined],
		]);
	});

	it("prepares the converted configuration and new pin in one package", async () => {
		const settings = service("v0.1.15", "v0.1.16", buildDeployWorkflow("main", "content"), true,
			'configuration: {}\nplugins:\n  - source: "@quartz-community/graph"\n    enabled: true\n');
		const build = await settings.inspectBuildVersion(repo);
		const { text, upserts } = await settings.prepareChanges(repo, build.remote, { upgrade: build.targetVersion, features: { slides: false } });
		expect(upserts.map(file => file.repoPath)).toEqual([CONFIG_PATH, ".glint-version"]);
		expect(text).toContain("graph:");
		expect(text).not.toContain("@quartz-community/");
		expect(text).toContain("slides: false");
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

	it("requires a fresh review when the workflow changes after staging an upgrade", async () => {
		const settings = service("v0.1.6", "v0.1.8", "# Customized workflow");
		const { remote } = await settings.inspectBuildVersion(repo);
		await expect(settings.prepareChanges(repo, remote, { upgrade: "v0.1.8" })).rejects.toThrow("build files changed");
	});
});

describe("preparing site features for publish", () => {
	it("prepares the active palette and its configuration together", async () => {
		const settings = service("v0.1.16", "v0.1.16", buildDeployWorkflow("main", "content"), true);
		const { remote } = await settings.inspectBuildVersion(repo);
		const { text, upserts } = await settings.prepareChanges(repo, remote, {
			themeName: "evening", customTheme: "name: evening\ncolors: {}\n",
		});
		expect(text).toContain("name: evening");
		expect(upserts.map(file => file.repoPath)).toEqual([CONFIG_PATH, "themes/evening/theme.yaml"]);
	});

	it("preserves raw YAML edits and applies subsequent feature toggles", async () => {
		const settings = service("v0.1.16", "v0.1.16", buildDeployWorkflow("main", "content"), true);
		const { remote } = await settings.inspectBuildVersion(repo);
		const base = remote.config?.text ?? "";
		const text = "# Manual edit\nconfiguration: { pageTitle: Example }\nplugins:\n  graph: true\n";
		const configDraft = { base, text };
		expect((await settings.prepareChanges(repo, remote, { configDraft })).text).toBe(text);
		expect((await settings.prepareChanges(repo, remote, { configDraft, features: { graph: false } })).text)
			.toBe(text.replace("graph: true", "graph: false"));
		await expect(settings.prepareChanges(repo, remote, { configDraft: { ...configDraft, base: "old configuration" } }))
			.rejects.toThrow("repository configuration changed");
	});

	it("combines a raw configuration edit and a preset change into one file", async () => {
		const settings = service("v0.1.16", "v0.1.16", buildDeployWorkflow("main", "content"), true);
		const { remote } = await settings.inspectBuildVersion(repo);
		const base = remote.config?.text ?? "";
		const { text, upserts } = await settings.prepareChanges(repo, remote, {
			configDraft: { base, text: "configuration:\n  pageTitle: Revised\n  theme:\n    name: default\nplugins: {}\n" },
			themeName: "nord",
		});
		expect(upserts.map(file => file.repoPath)).toEqual([CONFIG_PATH]);
		expect(text).toContain("pageTitle: Revised");
		expect(text).toContain("name: nord");
	});

	it("validates version-gated switches and preserves other settings", async () => {
		const settings = service("v0.1.10", "v0.1.10", buildDeployWorkflow("main", "content"), true);
		const { remote } = await settings.inspectBuildVersion(repo);
		await expect(settings.prepareChanges(repo, remote, { features: { "obsidian-plugin-excalidraw": true } }))
			.rejects.toThrow("needs Glint v0.1.11");
		const { text } = await settings.prepareChanges(repo, remote, { features: { graph: false } });
		expect(text).toBe("configuration: {}\nplugins:\n  graph: false\n");
	});
});
