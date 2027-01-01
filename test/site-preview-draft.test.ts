import { describe, expect, it, vi } from "vitest";
import { FileSystemAdapter, Notice } from "obsidian";
import type GlintPublishPlugin from "../src/main";
import { SitePreview } from "../src/ui/SitePreview";
import { siteKey } from "../src/settings";

vi.mock("obsidian", () => ({
	FileSystemAdapter: class { getBasePath() { return "/synthetic/vault"; } },
	Notice: vi.fn(),
}));
vi.mock("../src/ui/StatusBar", () => ({ StatusBarView: class { set() {} } }));
vi.mock("../src/ui/kit", () => ({ openExternal: vi.fn() }));
const { startPreview } = vi.hoisted(() => ({
	startPreview: vi.fn(async () => ({ url: "http://localhost:12345", stop() {} })),
}));
vi.mock("../src/site/LocalGlint", () => ({ isInstalled: () => true, startPreview }));

describe("preview configuration drafts", () => {
	it.each([false, true])("rejects a stale draft (preview already running: %s)", async alreadyRunning => {
		vi.clearAllMocks();
		const base = "configuration: {pageTitle: Old}";
		let remoteConfig = alreadyRunning ? base : "configuration: {pageTitle: Updated}";
		const repo = { owner: "owner", name: "repo", branch: "main", contentFolder: "content" };
		const plugin = {
			settings: { repo, filters: { excluded: [] }, pendingSites: { [siteKey(repo)]: {
				configDraft: { base, text: "configuration: {pageTitle: Draft}" },
			} } },
			app: { vault: { adapter: Object.create(FileSystemAdapter.prototype) as FileSystemAdapter, configDir: ".obsidian" } },
			siteSettings: { loadBuild: async () => ({
				config: remoteConfig, version: "v0.1.16", loadTheme: async () => undefined,
			}) },
			log: { add: vi.fn(), error: vi.fn() },
			addStatusBarItem: () => ({ remove() {} }),
			isLoggedIn: true, isSiteConfigured: true,
		};
		const preview = new SitePreview(plugin as unknown as GlintPublishPlugin);
		if (alreadyRunning) {
			await preview.open();
			expect(preview.state).toBe("running");
			remoteConfig = "configuration: {pageTitle: Updated}";
		}

		await preview.open();

		expect(startPreview).toHaveBeenCalledTimes(alreadyRunning ? 1 : 0);
		expect(Notice).toHaveBeenCalledWith(expect.stringContaining("repository configuration changed"));
		expect(preview.state).toBe("off");
	});
});
