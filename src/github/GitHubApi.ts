import { GitHubClient } from "./GitHubClient";

export interface GitHubUser {
	login: string;
	id: number;
	avatar_url?: string;
}

export interface GitHubInstallation {
	id: number;
	account: { login: string; avatar_url?: string; type?: string } | null;
	repository_selection?: string;
}

export interface GitHubRepo {
	id: number;
	name: string;
	full_name: string;
	owner: { login: string };
	private: boolean;
	default_branch: string;
	html_url: string;
	permissions?: { admin?: boolean; push?: boolean; pull?: boolean };
}

export interface GitHubBranch {
	name: string;
	commit: {
		sha: string;
		commit: {
			tree: { sha: string };
		};
	};
}

export interface GitHubTreeEntry {
	path: string;
	mode: string;
	type: "blob" | "tree" | "commit";
	sha: string;
	size?: number;
}

export interface GitHubTree {
	sha: string;
	tree: GitHubTreeEntry[];
	truncated?: boolean;
}

export interface GitHubBlob {
	sha: string;
	content: string;
	encoding: string;
	size: number;
}

export interface GitHubCommitResult {
	sha: string;
	html_url?: string;
	commit: { message: string };
}

export interface GitHubRef {
	ref: string;
	object: { sha: string; type: string };
}

export interface GitHubPages {
	html_url?: string;
	status?: string;
	build_type?: string;
}

export interface GitHubWorkflowRun {
	id: number;
	name?: string;
	path?: string;
	display_title?: string;
	status: string;
	conclusion: string | null;
	html_url: string;
	head_sha?: string;
	run_number?: number;
	created_at?: string;
	updated_at?: string;
}

export interface GitHubJob {
	conclusion: string | null;
	steps?: { name: string; conclusion: string | null }[];
}

export interface GitHubWorkflowRuns {
	total_count: number;
	workflow_runs: GitHubWorkflowRun[];
}

export interface CreateTreeEntry {
	path: string;
	mode: "100644" | "100755" | "040000" | "160000" | "120000";
	type: "blob" | "tree" | "commit";
	sha?: string | null;
	content?: string;
}

export class GitHubApi {
	constructor(readonly client: GitHubClient) {}

	async getLatestGlintVersion(): Promise<string> {
		const release = await this.client.publicRequest("/repos/artsbymat/glint/releases/latest");
		if (typeof release !== "object" || release === null ||
			!("tag_name" in release) || typeof release.tag_name !== "string" ||
			!/^v\d+\.\d+\.\d+$/.test(release.tag_name) ||
			!("assets" in release) || !Array.isArray(release.assets)) {
			throw new Error("GitHub returned an invalid Glint release.");
		}
		const tag = release.tag_name;
		const assets = new Set(release.assets.map((asset: unknown) =>
			typeof asset === "object" && asset !== null && "name" in asset ? asset.name : undefined));
		if (!assets.has(`glint-${tag}-x86_64-unknown-linux-musl.tar.gz`) || !assets.has("SHA256SUMS")) {
			throw new Error(`Glint ${tag} is missing the Linux archive or checksums required for deployment.`);
		}
		return tag;
	}

	async getUser(): Promise<GitHubUser> {
		return this.client.request<GitHubUser>("/user");
	}

	async listInstallations(): Promise<GitHubInstallation[]> {
		const result = await this.client.request<{ installations: GitHubInstallation[] }>(
			`/user/installations?per_page=100&_=${Date.now()}`,
		);
		return result.installations ?? [];
	}

	async listInstallationRepos(installationId: number): Promise<GitHubRepo[]> {
		const repos: GitHubRepo[] = [];
		for (let page = 1; page <= 5; page += 1) {
			const result = await this.client.request<{ repositories: GitHubRepo[] }>(
				`/user/installations/${installationId}/repositories?per_page=100&page=${page}`,
			);
			const batch = result.repositories ?? [];
			repos.push(...batch);
			if (batch.length < 100) break;
		}
		return repos;
	}

	async createRepo(name: string, isPrivate: boolean, description?: string): Promise<GitHubRepo> {
		return this.client.request<GitHubRepo>("/user/repos", {
			method: "POST",
			body: {
				name,
				private: isPrivate,
				description: description ?? "Glint site published from Obsidian",
				auto_init: false,
			},
		});
	}

	async getRepo(owner: string, repo: string): Promise<GitHubRepo> {
		return this.client.request<GitHubRepo>(`/repos/${owner}/${repo}`);
	}

	async getBranch(owner: string, repo: string, branch: string): Promise<GitHubBranch> {
		return this.client.request<GitHubBranch>(
			`/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}`,
		);
	}

	async hasBranches(owner: string, repo: string): Promise<boolean> {
		const branches = await this.client.request<Array<{ name: string }>>(
			`/repos/${owner}/${repo}/branches?per_page=1`,
		);
		return branches.length > 0;
	}

	async createFile(owner: string, repo: string, path: string, message: string, content: string): Promise<void> {
		const encodedPath = path.split("/").map(encodeURIComponent).join("/");
		await this.client.request(`/repos/${owner}/${repo}/contents/${encodedPath}`, {
			method: "PUT",
			body: { message, content },
		});
	}

	async getTree(owner: string, repo: string, sha: string): Promise<GitHubTree> {
		return this.client.request<GitHubTree>(`/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`);
	}

	async getBlob(owner: string, repo: string, sha: string): Promise<GitHubBlob> {
		return this.client.request<GitHubBlob>(`/repos/${owner}/${repo}/git/blobs/${sha}`);
	}

	async createBlob(owner: string, repo: string, content: string): Promise<{ sha: string }> {
		return this.client.request<{ sha: string }>(`/repos/${owner}/${repo}/git/blobs`, {
			method: "POST",
			body: { content, encoding: "base64" },
		});
	}

	async createTree(
		owner: string,
		repo: string,
		baseTree: string,
		tree: CreateTreeEntry[],
	): Promise<{ sha: string }> {
		return this.client.request<{ sha: string }>(`/repos/${owner}/${repo}/git/trees`, {
			method: "POST",
			body: { base_tree: baseTree, tree },
		});
	}

	async createCommit(
		owner: string,
		repo: string,
		message: string,
		treeSha: string,
		parentSha: string,
	): Promise<GitHubCommitResult> {
		return this.client.request<GitHubCommitResult>(`/repos/${owner}/${repo}/git/commits`, {
			method: "POST",
			body: { message, tree: treeSha, parents: [parentSha] },
		});
	}

	async updateBranchRef(
		owner: string,
		repo: string,
		branch: string,
		sha: string,
	): Promise<GitHubRef> {
		return this.client.request<GitHubRef>(
			`/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`,
			{
				method: "PATCH",
				body: { sha, force: false },
			},
		);
	}

	async getPages(owner: string, repo: string): Promise<GitHubPages | null> {
		try {
			return await this.client.request<GitHubPages>(`/repos/${owner}/${repo}/pages`);
		} catch (error) {
			if (isStatus(error, 404)) return null;
			throw error;
		}
	}

	async enablePages(owner: string, repo: string): Promise<GitHubPages> {
		return this.client.request<GitHubPages>(`/repos/${owner}/${repo}/pages`, {
			method: "POST",
			body: { build_type: "workflow" },
		});
	}

	async updatePages(owner: string, repo: string): Promise<void> {
		await this.client.request<void>(`/repos/${owner}/${repo}/pages`, {
			method: "PUT",
			body: { build_type: "workflow" },
		});
	}

	async listWorkflowRunsForCommit(
		owner: string,
		repo: string,
		commitSha: string,
	): Promise<GitHubWorkflowRun[]> {
		const result = await this.client.request<GitHubWorkflowRuns>(
			`/repos/${owner}/${repo}/actions/runs?head_sha=${encodeURIComponent(commitSha)}&per_page=10`,
		);
		return result.workflow_runs ?? [];
	}

	async listRunJobs(owner: string, repo: string, runId: number): Promise<GitHubJob[]> {
		const result = await this.client.request<{ jobs?: GitHubJob[] }>(`/repos/${owner}/${repo}/actions/runs/${runId}/jobs`);
		return result.jobs ?? [];
	}

	async listWorkflowRuns(
		owner: string,
		repo: string,
		perPage = 30,
	): Promise<GitHubWorkflowRun[]> {
		const result = await this.client.request<GitHubWorkflowRuns>(
			`/repos/${owner}/${repo}/actions/runs?per_page=${perPage}`,
		);
		return result.workflow_runs ?? [];
	}
}

function isStatus(error: unknown, status: number): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"status" in error &&
		(error as { status: number }).status === status
	);
}
