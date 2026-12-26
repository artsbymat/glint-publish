import { describe, expect, it, vi } from "vitest";
import { GitHubApi, GitHubPages, GitHubRepo } from "../src/github/GitHubApi";
import { GitHubClient } from "../src/github/GitHubClient";
import { GitHubError } from "../src/github/GitHubError";
import { gitBlobSha } from "../src/publish/BlobHash";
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
		getLatestGlintVersion: vi.fn().mockResolvedValue("v0.1.10"),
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
	it("creates an empty GitHub repository without auto-initializing a README", async () => {
		const request = vi.fn().mockResolvedValue(repo());
		const api = new GitHubApi({ request } as unknown as GitHubClient);

		await expect(service(api).createRepository("notes", false, "https://owner.github.io/notes")).resolves.toEqual(repo());
		expect(request).toHaveBeenCalledExactlyOnceWith("/user/repos", {
			method: "POST",
			body: expect.objectContaining({ auto_init: false }),
		});
	});

	it("leaves Pages configuration until setup", async () => {
		const api = apiStub({ createRepo: vi.fn().mockResolvedValue(repo()) });

		await expect(service(api).createRepository("notes", false, "https://owner.github.io/notes")).resolves.toEqual(repo());
		expect(api.getPages).not.toHaveBeenCalled();
		expect(api.listWorkflowRuns).not.toHaveBeenCalled();
		expect(api.createRepo).toHaveBeenCalledWith("notes", false, "https://owner.github.io/notes");
	});

	it("adopts the repository a previous wizard run already created", async () => {
		const api = apiStub({
			createRepo: vi.fn().mockRejectedValue(new GitHubError(422, "name already exists")),
			getRepo: vi.fn().mockResolvedValue(repo()),
		});

		const created = await service(api).createRepository("notes", false, "https://owner.github.io/notes");

		expect(created).toEqual(repo());
		expect(api.enablePages).not.toHaveBeenCalled();
	});

	it("keeps the original error when the 422 is not a name clash", async () => {
		const api = apiStub({
			createRepo: vi.fn().mockRejectedValue(new GitHubError(422, "invalid name")),
			getRepo: vi.fn().mockRejectedValue(new GitHubError(404, "Not Found")),
		});

		await expect(service(api).createRepository("notes", false, "https://owner.github.io/notes")).rejects.toThrow("invalid name");
	});
});

describe("saved repository", () => {
	it("counts as gone only when GitHub answers 404", async () => {
		const check = (getRepo: () => Promise<GitHubRepo>) =>
			service(apiStub({ getRepo })).repositoryExists("owner", "notes");
		expect(await check(async () => repo())).toBe(true);
		expect(await check(async () => { throw new GitHubError(404, "Not Found"); })).toBe(false);
		await expect(check(async () => { throw new GitHubError(500, "Down"); })).rejects.toThrow("Down");
	});
});

describe("setup", () => {
	const request = {
		repo: repo(),
		branch: "main",
		contentFolder: "content",
		pageTitle: "Notes",
		baseUrl: "owner.github.io/notes",
		disableExplicitPublish: false,
		homepage: { path: "index.md", text: "Hello" },
		confirmReplacement: async () => false,
	};

	it("stops before committing if the first release lookup fails", async () => {
		vi.mocked(fetchRemoteContent).mockResolvedValueOnce(remoteContent());
		const api = apiStub({ getLatestGlintVersion: vi.fn().mockRejectedValue(new Error("Offline")) });
		await expect(service(api).setup(request)).rejects.toThrow("Offline");
		expect(commitFiles).not.toHaveBeenCalled();
	});

	it("requires confirmation before replacing an existing index and respects a saved pin", async () => {
		const remote = remoteContent();
		remote.files.set("index.md", { path: "index.md", blobSha: "original" });
		remote.repoPaths.add(".glint-version");
		vi.mocked(fetchRemoteContent).mockResolvedValueOnce(remote);
		const api = apiStub();
		const confirmReplacement = vi.fn().mockResolvedValue(false);
		await expect(service(api).setup({ ...request, confirmReplacement,
			homepage: { ...request.homepage, path: "Start.md" },
		})).rejects.toThrow("cancelled");
		expect(confirmReplacement).toHaveBeenCalledWith(expect.stringContaining("content/index.md"));
		expect(api.getLatestGlintVersion).not.toHaveBeenCalled();
		expect(commitFiles).not.toHaveBeenCalled();
	});

	it("initializes an empty repository without publishing, then pushes the Glint workflow", async () => {
		const steps: string[] = [];
		const api = apiStub({
			hasBranches: vi.fn().mockResolvedValue(false),
			enablePages: vi.fn(async () => {
				steps.push("pages");
				if (steps.length === 1) throw new GitHubError(422, "Repository is empty");
				return { build_type: "workflow", html_url: "https://owner.github.io/notes" };
			}),
			createFile: vi.fn(async () => { steps.push("initialize"); }),
		});
		const remote = remoteContent();
		remote.repoPaths.add(".gitignore");
		vi.mocked(fetchRemoteContent)
			.mockRejectedValueOnce(new GitHubError(404, "Branch not found"))
			.mockResolvedValueOnce(remote);
		vi.mocked(commitFiles).mockImplementationOnce(async (_api, commit) => {
			steps.push(commit.message);
			expect(commit.upserts.map((file) => file.repoPath)).toEqual([
				"glint.config.yaml", "scripts/build-site.sh", ".github/workflows/deploy.yml", ".glint-version",
			]);
			return { commitSha: "setup", uploaded: 4, deleted: 0 };
		});

		const result = await service(api).setup(request);

		expect(api.createFile).toHaveBeenCalledExactlyOnceWith(
			"owner", "notes", ".gitignore", "Initialize Glint repository", expect.any(String),
		);
		expect(api.listWorkflowRuns).not.toHaveBeenCalled();
		expect(steps).toEqual(["pages", "initialize", "pages", "Set up Glint project [skip ci]"]);
		expect(result.commitSha).toBe("setup");
		expect(result.awaitingPublish).toBe(true);
		expect(result.pagesEnabled).toBe(true);
	});

	it("builds right away when the homepage is already on GitHub", async () => {
		const remote = remoteContent();
		remote.files.set("index.md", { path: "index.md", blobSha: await gitBlobSha(new TextEncoder().encode("Hello")) });
		vi.mocked(fetchRemoteContent).mockResolvedValueOnce(remote);
		vi.mocked(commitFiles).mockResolvedValueOnce({ commitSha: "setup", uploaded: 4, deleted: 0 });

		const result = await service(apiStub()).setup(request);

		expect(vi.mocked(commitFiles).mock.lastCall?.[1].message).toBe("Set up Glint project");
		expect(result.awaitingPublish).toBe(false);
	});

	it("does not initialize an existing repository when the requested branch is missing", async () => {
		const api = apiStub({
			hasBranches: vi.fn().mockResolvedValue(true),
			createFile: vi.fn(),
		});
		vi.mocked(fetchRemoteContent).mockRejectedValueOnce(new GitHubError(404, "Branch not found"));

		await expect(service(api).setup(request)).rejects.toThrow("Branch not found");

		expect(api.createFile).not.toHaveBeenCalled();
		expect(api.getPages).not.toHaveBeenCalled();
	});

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
			homepage: { path: "index.md", text: "Hello" },
			confirmReplacement: async () => false,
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
			homepage: { path: "index.md", text: "Hello" },
			confirmReplacement: async () => false,
		});

		expect(api.updatePages).toHaveBeenCalledWith("owner", "notes");
		expect(order).toContain("poll");
		expect(order.indexOf("commit")).toBe(order.length - 1);
	});
});
