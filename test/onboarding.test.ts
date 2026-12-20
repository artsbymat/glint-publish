import { describe, expect, it, vi } from "vitest";
import { GitHubApi, GitHubPages, GitHubRepo } from "../src/github/GitHubApi";
import { GitHubError } from "../src/github/GitHubError";
import { commitFiles } from "../src/publish/Publisher";
import { OnboardingService } from "../src/site/OnboardingService";
import { fetchRemoteContent, RemoteContent } from "../src/site/RemoteTree";

vi.mock("../src/site/RemoteTree", () => ({
	fetchRemoteContent: vi.fn(),
}));

vi.mock("../src/publish/Publisher", () => ({
	commitFiles: vi.fn(),
}));

function apiStub(overrides: Partial<GitHubApi> = {}): GitHubApi {
	return {
		createRepo: vi.fn(),
		getPages: vi.fn().mockResolvedValue(null),
		enablePages: vi.fn().mockResolvedValue({ html_url: "https://owner.github.io/repo" }),
		updatePages: vi.fn().mockResolvedValue(undefined),
		listWorkflowRuns: vi.fn().mockResolvedValue([]),
		getUser: vi.fn().mockResolvedValue({ login: "owner", id: 1 }),
		getRepo: vi.fn().mockResolvedValue(repo()),
		...overrides,
	} as unknown as GitHubApi;
}

function service(api: GitHubApi): OnboardingService {
	return new OnboardingService(api, async () => {});
}

function repo(): GitHubRepo {
	return {
		id: 1,
		name: "notes",
		full_name: "owner/notes",
		owner: { login: "owner" },
		private: false,
		default_branch: "main",
		html_url: "https://github.com/owner/notes",
	};
}

function remoteContent(): RemoteContent {
	return {
		baseCommitSha: "base-commit",
		baseTreeSha: "base-tree",
		files: new Map(),
		config: null,
		repoPaths: new Set(),
		buildFiles: new Map(),
	};
}

describe("ensurePages", () => {
	it("creates an Actions site when the repository has none", async () => {
		const api = apiStub();
		const result = await service(api).ensurePages("owner", "notes");

		expect(api.enablePages).toHaveBeenCalledWith("owner", "notes");
		expect(api.updatePages).not.toHaveBeenCalled();
		expect(result).toEqual({ enabled: true, url: "https://owner.github.io/repo" });
	});

	it("switches an existing legacy site to GitHub Actions", async () => {
		const existing: GitHubPages = {
			html_url: "https://owner.github.io/notes",
			build_type: "legacy",
		};
		const api = apiStub({ getPages: vi.fn().mockResolvedValue(existing) });

		const result = await service(api).ensurePages("owner", "notes");

		expect(api.updatePages).toHaveBeenCalledWith("owner", "notes");
		expect(api.enablePages).not.toHaveBeenCalled();
		expect(result).toEqual({
			enabled: true,
			url: "https://owner.github.io/notes",
			switched: true,
		});
	});

	it("leaves an Actions site untouched", async () => {
		const api = apiStub({
			getPages: vi.fn().mockResolvedValue({ build_type: "workflow", html_url: "https://owner.github.io" }),
		});

		const result = await service(api).ensurePages("owner", "owner.github.io");

		expect(api.enablePages).not.toHaveBeenCalled();
		expect(api.updatePages).not.toHaveBeenCalled();
		expect(result).toEqual({ enabled: true, url: "https://owner.github.io" });
	});

	it("switches the site when creation loses a race", async () => {
		const existing: GitHubPages = { build_type: "legacy", html_url: "https://owner.github.io/notes" };
		const api = apiStub({
			getPages: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(existing),
			enablePages: vi.fn().mockRejectedValue(new GitHubError(409, "Conflict")),
		});

		const result = await service(api).ensurePages("owner", "notes");

		expect(api.updatePages).toHaveBeenCalledWith("owner", "notes");
		expect(result).toEqual({ enabled: true, url: "https://owner.github.io/notes" });
	});

	it("reports the reason when Pages cannot be configured", async () => {
		const api = apiStub({
			getPages: vi.fn().mockResolvedValue({ build_type: "legacy" }),
			updatePages: vi.fn().mockRejectedValue(new GitHubError(403, "Resource not accessible")),
		});

		const result = await service(api).ensurePages("owner", "notes");

		expect(result.enabled).toBe(false);
		expect(result.error).toContain("Resource not accessible");
	});
});

describe("repository creation", () => {
	it("points GitHub Pages at GitHub Actions when the repository is created", async () => {
		const api = apiStub({
			createRepo: vi.fn().mockResolvedValue(repo()),
			listWorkflowRuns: vi.fn().mockResolvedValue([]),
		});

		const created = await service(api).createRepository("notes", false);

		expect(created.repo).toEqual(repo());
		expect(api.enablePages).toHaveBeenCalledWith("owner", "notes");
		expect(created.pages).toEqual({ enabled: true, url: "https://owner.github.io/repo" });
	});

	it("waits for the auto-init legacy Pages build before returning", async () => {
		let legacyDone = false;
		const api = apiStub({
			createRepo: vi.fn().mockResolvedValue(repo()),
			listWorkflowRuns: vi.fn(async () => {
				if (legacyDone) return [];
				legacyDone = true;
				return [
					{
						id: 1,
						path: "dynamic/pages/pages-build-deployment",
						status: "queued",
						conclusion: null,
						html_url: "https://github.com/owner/notes/actions/runs/1",
					},
				];
			}),
		});

		const created = await service(api).createRepository("notes", false);

		expect(created.pages.enabled).toBe(true);
		expect(vi.mocked(api.listWorkflowRuns).mock.calls.length).toBeGreaterThanOrEqual(2);
	});

	it("does not fail setup when the Actions API is unavailable", async () => {
		const api = apiStub({
			createRepo: vi.fn().mockResolvedValue(repo()),
			listWorkflowRuns: vi.fn().mockRejectedValue(new GitHubError(403, "Resource not accessible")),
		});

		const created = await service(api).createRepository("notes", false);

		expect(created.pages.enabled).toBe(true);
	});

	it("adopts the repository a previous wizard run already created", async () => {
		const api = apiStub({
			createRepo: vi.fn().mockRejectedValue(new GitHubError(422, "name already exists")),
			getRepo: vi.fn().mockResolvedValue(repo()),
		});

		const created = await service(api).createRepository("notes", false);

		expect(created.repo).toEqual(repo());
		expect(api.enablePages).toHaveBeenCalledWith("owner", "notes");
	});

	it("keeps the original error when the 422 is not a name clash", async () => {
		const api = apiStub({
			createRepo: vi.fn().mockRejectedValue(new GitHubError(422, "invalid name")),
			getRepo: vi.fn().mockRejectedValue(new GitHubError(404, "Not Found")),
		});

		await expect(service(api).createRepository("notes", false)).rejects.toThrow("invalid name");
	});
});

describe("setup", () => {
	it("configures Pages before the commit that triggers the first deploy", async () => {
		const calls: string[] = [];
		const api = apiStub({
			getPages: vi.fn(async () => {
				calls.push("pages");
				return null;
			}),
		});
		vi.mocked(fetchRemoteContent).mockResolvedValue(remoteContent());
		vi.mocked(commitFiles).mockImplementation(async () => {
			calls.push("commit");
			return { commitSha: "commit-sha", uploaded: 4, deleted: 0 };
		});

		const result = await service(api).setup({
			repo: repo(),
			branch: "main",
			contentFolder: "content",
			pageTitle: "Notes",
			baseUrl: "owner.github.io/notes",
			disableExplicitPublish: false,
		});

		expect(calls).toEqual(["pages", "commit"]);
		expect(result.pagesEnabled).toBe(true);
		expect(result.pagesUrl).toBe("https://owner.github.io/repo");
		expect(result.warnings).toEqual([]);
	});

	it("waits out the legacy build of a just-switched site before committing", async () => {
		const order: string[] = [];
		let legacyDone = false;
		const api = apiStub({
			getPages: vi
				.fn()
				.mockResolvedValue({ build_type: "legacy", html_url: "https://owner.github.io/notes" }),
			listWorkflowRuns: vi.fn(async () => {
				order.push("poll");
				if (legacyDone) return [];
				legacyDone = true;
				return [
					{
						id: 7,
						path: "dynamic/pages/pages-build-deployment",
						status: "in_progress",
						conclusion: null,
						html_url: "https://github.com/owner/notes/actions/runs/7",
					},
				];
			}),
		});
		vi.mocked(fetchRemoteContent).mockResolvedValue(remoteContent());
		vi.mocked(commitFiles).mockImplementation(async () => {
			order.push("commit");
			return { commitSha: "commit-sha", uploaded: 4, deleted: 0 };
		});

		await service(api).setup({
			repo: repo(),
			branch: "main",
			contentFolder: "content",
			pageTitle: "Notes",
			baseUrl: "owner.github.io/notes",
			disableExplicitPublish: false,
		});

		expect(api.updatePages).toHaveBeenCalledWith("owner", "notes");
		expect(order).toContain("poll");
		expect(order.indexOf("commit")).toBe(order.length - 1);
	});
});
