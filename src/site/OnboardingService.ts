import { GitHubApi, GitHubInstallation, GitHubRepo } from "../github/GitHubApi";
import { CONFIG_PATH, BUILD_SCRIPT_PATH } from "../constants";
import { bytesToBase64 } from "../utils/format";
import { commitFiles, PublishUpsert } from "../publish/Publisher";
import {
	buildGitignore,
	buildPlaceholderIndex,
	readConfigValues,
	setupFiles,
	updateConfigText,
} from "./GlintProject";
import { fetchRemoteContent } from "./RemoteTree";

export interface PagesResult {
	enabled: boolean;
	url?: string;
	switched?: boolean;
	error?: string;
}

export interface SetupRequest {
	repo: GitHubRepo;
	branch: string;
	contentFolder: string;
	pageTitle: string;
	baseUrl: string;
	disableExplicitPublish: boolean;
	configDir?: string;
}

export interface SetupResult {
	commitSha: string | null;
	createdFiles: string[];
	pagesEnabled: boolean;
	pagesUrl?: string;
	warnings: string[];
}

export interface InstallationCheck {
	installed: boolean;
	installation: GitHubInstallation | null;
}

const SETUP_MESSAGE = "Set up Glint project";

const PAGES_BUILD_PATH = "dynamic/pages/";
const PAGES_BUILD_POLL_MS = 3_000;
const PAGES_BUILD_TIMEOUT_MS = 5 * 60_000;
const PAGES_BUILD_SETTLE_MS = 5_000;

export class OnboardingService {
	constructor(
		private readonly api: GitHubApi,
		private readonly wait: (ms: number) => Promise<void> = sleep,
	) {}

	async checkInstallation(): Promise<InstallationCheck> {
		const installations = await this.api.listInstallations();
		if (installations.length === 0) return { installed: false, installation: null };
		return { installed: true, installation: installations[0] ?? null };
	}

	async listAllRepos(): Promise<GitHubRepo[]> {
		const installations = await this.api.listInstallations();
		const repos = new Map<string, GitHubRepo>();
		for (const installation of installations) {
			const list = await this.api.listInstallationRepos(installation.id);
			for (const repo of list) repos.set(repo.full_name, repo);
		}
		return [...repos.values()].sort((a, b) => a.full_name.localeCompare(b.full_name));
	}

	async createRepository(name: string, isPrivate: boolean): Promise<GitHubRepo> {
		try {
			return await this.api.createRepo(name, isPrivate);
		} catch (error) {
			if (errorStatus(error) !== 422) throw error;
			const existing = await this.findOwnRepo(name);
			if (!existing) throw error;
			return existing;
		}
	}

	private async findOwnRepo(name: string): Promise<GitHubRepo | null> {
		const user = await this.api.getUser();
		try {
			return await this.api.getRepo(user.login, name);
		} catch {
			return null;
		}
	}

	private async prepareRepository(request: SetupRequest) {
		const { repo, branch, contentFolder } = request;
		const owner = repo.owner.login;
		const readRemote = () => fetchRemoteContent(this.api, owner, repo.name, branch, contentFolder);
		try {
			return { remote: await readRemote(), initialized: false };
		} catch (error) {
			const status = errorStatus(error);
			if ((status !== 404 && status !== 409) || branch !== repo.default_branch ||
				await this.api.hasBranches(owner, repo.name)) {
				throw error;
			}
		}
		const pages = await this.ensurePages(owner, repo.name);
		try {
			await this.api.createFile(
				owner,
				repo.name,
				".gitignore",
				"Initialize Glint repository",
				bytesToBase64(new TextEncoder().encode(buildGitignore())),
			);
		} catch (error) {
			const status = errorStatus(error);
			if (status !== 409 && status !== 422) throw error;
			return { remote: await readRemote(), initialized: false, pages };
		}
		return { remote: await readRemote(), initialized: true, pages };
	}

	async setup(request: SetupRequest): Promise<SetupResult> {
		const owner = request.repo.owner.login;
		const name = request.repo.name;
		const { remote, initialized, pages: earlyPages } = await this.prepareRepository(request);
		const warnings: string[] = [];
		const existingConfig = remote.config ? readConfigValues(remote.config.text) : null;
		if (remote.config && !existingConfig) {
			throw new Error(`${CONFIG_PATH} is not valid YAML. Fix it in the repository, then try again.`);
		}
		if (existingConfig?.explicitPublish && !request.disableExplicitPublish) {
			warnings.push(
				"explicit-publish is enabled. Glint will hide notes without publish: true until it is turned off.",
			);
		}

		const upserts: PublishUpsert[] = [];
		const createdFiles: string[] = initialized ? [".gitignore"] : [];

		if (remote.config && existingConfig?.explicitPublish && request.disableExplicitPublish) {
			upserts.push({
				repoPath: CONFIG_PATH,
				bytes: new TextEncoder().encode(
					updateConfigText(remote.config.text, {
						disableExplicitPublish: true,
					}),
				),
			});
		}

		for (const file of setupFiles(
			{ pageTitle: request.pageTitle, baseUrl: request.baseUrl, explicitPublish: false },
			request.branch,
			request.contentFolder,
			request.configDir,
		)) {
			if (!remote.repoPaths.has(file.path)) {
				upserts.push({
					repoPath: file.path,
					bytes: new TextEncoder().encode(file.content),
					executable: file.path === BUILD_SCRIPT_PATH,
				});
				createdFiles.push(file.path);
			}
		}

		const hasContentFile = [...remote.repoPaths].some((path) =>
			path.startsWith(`${request.contentFolder}/`),
		);
		if (!hasContentFile && !upserts.some((file) => file.repoPath.startsWith(`${request.contentFolder}/`))) {
			upserts.push({
				repoPath: `${request.contentFolder}/index.md`,
				bytes: new TextEncoder().encode(buildPlaceholderIndex(request.pageTitle)),
			});
			createdFiles.push(`${request.contentFolder}/index.md`);
		}

		const pages = earlyPages?.enabled ? earlyPages : await this.ensurePages(owner, name);
		if (pages.enabled && pages.switched) {
			await this.settleLegacyBuilds(owner, name, PAGES_BUILD_SETTLE_MS);
		}

		let commitSha: string | null = null;
		if (upserts.length > 0) {
			const result = await commitFiles(this.api, {
				owner,
				repo: name,
				branch: request.branch,
				baseCommitSha: remote.baseCommitSha,
				baseTreeSha: remote.baseTreeSha,
				message: SETUP_MESSAGE,
				upserts,
				deletions: [],
			});
			commitSha = result.commitSha;
		}

		if (!pages.enabled) {
			warnings.push(
				`GitHub Pages could not be configured automatically${pages.error ? `: ${pages.error}` : "."} Enable it in repository Settings → Pages and choose "GitHub Actions".`,
			);
		}
		return {
			commitSha,
			createdFiles: [...new Set(createdFiles)],
			pagesEnabled: pages.enabled,
			pagesUrl: pages.url,
			warnings,
		};
	}

	async ensurePages(owner: string, repo: string): Promise<PagesResult> {
		try {
			const existing = await this.api.getPages(owner, repo);
			if (existing?.build_type === "workflow") {
				return { enabled: true, url: existing.html_url };
			}
			if (existing) {
				await this.api.updatePages(owner, repo);
				return { enabled: true, url: existing.html_url, switched: true };
			}
			const pages = await this.api.enablePages(owner, repo);
			return { enabled: true, url: pages.html_url };
		} catch (error) {
			const status = errorStatus(error);
			if (status === 409 || status === 422) {
				return this.switchExistingPages(owner, repo, error);
			}
			return { enabled: false, error: pagesErrorMessage(error) };
		}
	}

	async settleLegacyBuilds(owner: string, repo: string, graceMs = 0): Promise<void> {
		const deadline = Date.now() + PAGES_BUILD_TIMEOUT_MS;
		let sawLegacyBuild = false;
		if (graceMs > 0) await this.wait(graceMs);
		while (Date.now() < deadline) {
			let runs;
			try {
				runs = await this.api.listWorkflowRuns(owner, repo);
			} catch {
				return;
			}
			const legacy = runs.filter(
				(run) => run.path?.startsWith(PAGES_BUILD_PATH) && run.status !== "completed",
			);
			if (legacy.length === 0) {
				if (sawLegacyBuild) {
					await this.wait(PAGES_BUILD_SETTLE_MS);
				}
				return;
			}
			sawLegacyBuild = true;
			await this.wait(PAGES_BUILD_POLL_MS);
		}
	}

	private async switchExistingPages(
		owner: string,
		repo: string,
		originalError: unknown,
	): Promise<PagesResult> {
		try {
			const existing = await this.api.getPages(owner, repo);
			if (!existing) return { enabled: false, error: pagesErrorMessage(originalError) };
			if (existing.build_type === "workflow") {
				return { enabled: true, url: existing.html_url };
			}
			await this.api.updatePages(owner, repo);
			return { enabled: true, url: existing.html_url };
		} catch (error) {
			return { enabled: false, error: pagesErrorMessage(error) };
		}
	}
}

function errorStatus(error: unknown): number {
	return typeof error === "object" && error !== null && "status" in error
		? (error as { status: number }).status
		: 0;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => {
		window.setTimeout(resolve, ms);
	});
}

function pagesErrorMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.trim() || "GitHub did not explain the failure.";
}
