import { GitHubApi } from "../github/GitHubApi";
import { BUILD_SCRIPT_PATH, CONFIG_PATH, CONFIG_COMMIT_MESSAGE, WORKFLOW_PATH } from "../constants";
import { commitFiles } from "../publish/Publisher";
import { SITE_FEATURES, supportsFeature } from "./SiteFeatures";
import { fetchRemoteContent, readBlobText, RemoteContent } from "./RemoteTree";
import {
	buildDeployWorkflow, buildSiteScript, VERSION_PATH,
	readConfigFeatures, readConfigValues, updateConfigText,
} from "./GlintProject";
import { RepoSettings } from "../settings";

export interface LoadedConfig {
	pageTitle: string;
	baseUrl: string;
	explicitPublish: boolean;
	ignorePatterns: string[];
	exists: boolean;
	version: string | null;
	features: Map<string, boolean>;
}

export class SiteSettingsService {
	constructor(private readonly api: GitHubApi) {}

	/** The Glint version takes three more requests, so only screens that need it ask for it. */
	async load(repo: RepoSettings, withVersion = false): Promise<LoadedConfig> {
		const remote = await fetchRemoteContent(
			this.api,
			repo.owner,
			repo.name,
			repo.branch,
			repo.contentFolder,
		);
		if (!remote.config) {
			return {
				pageTitle: "",
				baseUrl: "",
				explicitPublish: false,
				ignorePatterns: [],
				exists: false,
				version: null,
				features: new Map(),
			};
		}
		const values = readConfigValues(remote.config.text);
		if (!values) {
			throw new Error(`${CONFIG_PATH} is not valid YAML. Fix it in the repository, then reload.`);
		}
		const version = withVersion ? await this.readVersion(repo, remote) : null;
		return { ...values, exists: true, version, features: readConfigFeatures(remote.config.text, version) };
	}

	/** What a local build needs to match the live one. */
	async loadBuild(repo: RepoSettings): Promise<{ config: string; version: string | null }> {
		const remote = await fetchRemoteContent(this.api, repo.owner, repo.name, repo.branch, repo.contentFolder);
		if (!remote.config) throw new Error(`No ${CONFIG_PATH} found in this repository.`);
		return { config: remote.config.text, version: await this.readVersion(repo, remote) };
	}

	private async readBuildFiles(repo: RepoSettings, remote: RemoteContent) {
		const [script = "", workflow = "", pin = ""] = await Promise.all([BUILD_SCRIPT_PATH, WORKFLOW_PATH, VERSION_PATH].map(async (path) => {
			const sha = remote.buildFiles.get(path);
			return sha ? readBlobText(await this.api.getBlob(repo.owner, repo.name, sha)) : "";
		}));
		const version = pin.trim() || script.match(/GLINT_VERSION:-([^}]+)}/)?.[1];
		const configuredVersion = workflow.match(/^\s+GLINT_VERSION:\s*["']?(v[\d.]+)["']?\s*$/m)?.[1];
		return { script, workflow, pin, version, configuredVersion };
	}

	private async readVersion(repo: RepoSettings, remote: RemoteContent): Promise<string | null> {
		const { version, configuredVersion } = await this.readBuildFiles(repo, remote);
		return configuredVersion ?? version ?? null;
	}

	async inspectBuildVersion(repo: RepoSettings) {
		const [remote, latestVersion] = await Promise.all([
			fetchRemoteContent(this.api, repo.owner, repo.name, repo.branch, repo.contentFolder),
			this.api.getLatestGlintVersion(),
		]);
		const { script, workflow, pin, version, configuredVersion } = await this.readBuildFiles(repo, remote);
		const standardScript = version && /^v\d+\.\d+\.\d+$/.test(version) && script === buildSiteScript(pin ? undefined : version);
		const incremental = workflow === buildDeployWorkflow(repo.branch, repo.contentFolder, true, pin ? undefined : version);
		const legacy = workflow === buildDeployWorkflow(repo.branch, repo.contentFolder, false);
		const currentVersion = configuredVersion ?? version;
		const newerRelease = !!version && latestVersion.localeCompare(version, "en", { numeric: true }) > 0;
		const targetVersion = standardScript && (incremental || legacy)
			? (newerRelease ? latestVersion : !pin && latestVersion === version ? version : undefined)
			: undefined;
		return { migrate: !pin, remote, version, configuredVersion, currentVersion, latestVersion, targetVersion };
	}

	async upgradeBuildVersion(repo: RepoSettings, reviewedCommit: string, reviewedVersion: string): Promise<string> {
		const { remote, migrate, version, targetVersion } = await this.inspectBuildVersion(repo);
		if (remote.baseCommitSha !== reviewedCommit || targetVersion !== reviewedVersion) {
			throw new Error("The build configuration or latest release changed. Check for upgrades again.");
		}
		const encode = (text: string) => new TextEncoder().encode(text);
		const upserts = [
			...(migrate ? [
				{ repoPath: WORKFLOW_PATH, bytes: encode(buildDeployWorkflow(repo.branch, repo.contentFolder)) },
				{ repoPath: BUILD_SCRIPT_PATH, bytes: encode(buildSiteScript()), executable: true },
			] : []),
			{ repoPath: VERSION_PATH, bytes: encode(targetVersion + "\n") },
		];
		const result = await commitFiles(this.api, {
			owner: repo.owner,
			repo: repo.name,
			branch: repo.branch,
			baseCommitSha: remote.baseCommitSha,
			baseTreeSha: remote.baseTreeSha,
			message: targetVersion !== version ? `Upgrade Glint to ${targetVersion}` : "Migrate Glint version pin",
			upserts,
			deletions: [],
			beforeUpdate: async () => {
				const branch = await this.api.getBranch(repo.owner, repo.name, repo.branch);
				if (branch.commit.sha !== reviewedCommit) {
					throw new Error("The branch changed. Review the Glint upgrade again.");
				}
			},
		});
		return result.commitSha;
	}

	async save(
		repo: RepoSettings,
		values: { pageTitle?: string; baseUrl?: string; features?: ReadonlyMap<string, boolean> },
	): Promise<string> {
		const remote = await fetchRemoteContent(
			this.api,
			repo.owner,
			repo.name,
			repo.branch,
			repo.contentFolder,
		);
		if (!remote.config) {
			throw new Error(`No ${CONFIG_PATH} found in this repository.`);
		}
		const enabled = SITE_FEATURES.filter(feature => feature.since && values.features?.get(feature.key));
		if (enabled.length) {
			const version = await this.readVersion(repo, remote);
			const old = enabled.find(feature => !supportsFeature(feature, version));
			if (old) throw new Error(`${old.name} needs Glint ${old.since} or later. Upgrade Glint first.`);
		}
		const text = updateConfigText(remote.config.text, values);
		const result = await commitFiles(this.api, {
			owner: repo.owner,
			repo: repo.name,
			branch: repo.branch,
			baseCommitSha: remote.baseCommitSha,
			baseTreeSha: remote.baseTreeSha,
			message: CONFIG_COMMIT_MESSAGE,
			upserts: [{ repoPath: CONFIG_PATH, bytes: new TextEncoder().encode(text) }],
			deletions: [],
		});
		return result.commitSha;
	}
}
