import { GitHubApi } from "../github/GitHubApi";
import { BUILD_SCRIPT_PATH, CONFIG_PATH, CONFIG_COMMIT_MESSAGE, WORKFLOW_PATH } from "../constants";
import { commitFiles } from "../publish/Publisher";
import { fetchRemoteContent, readBlobText } from "./RemoteTree";
import {
	buildDeployWorkflow, buildSiteScript,
	readConfigValues, updateConfigText,
} from "./GlintProject";
import { RepoSettings } from "../settings";

export interface LoadedConfig {
	pageTitle: string;
	baseUrl: string;
	explicitPublish: boolean;
	ignorePatterns: string[];
	exists: boolean;
}

export class SiteSettingsService {
	constructor(private readonly api: GitHubApi) {}

	async load(repo: RepoSettings): Promise<LoadedConfig> {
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
			};
		}
		const values = readConfigValues(remote.config.text);
		if (!values) {
			throw new Error(`${CONFIG_PATH} is not valid YAML. Fix it in the repository, then reload.`);
		}
		return { ...values, exists: true };
	}

	async inspectBuildVersion(repo: RepoSettings) {
		const [remote, latestVersion] = await Promise.all([
			fetchRemoteContent(this.api, repo.owner, repo.name, repo.branch, repo.contentFolder),
			this.api.getLatestGlintVersion(),
		]);
		const [script, workflow] = await Promise.all([BUILD_SCRIPT_PATH, WORKFLOW_PATH].map(async (path) => {
			const sha = remote.buildFiles.get(path);
			return sha ? readBlobText(await this.api.getBlob(repo.owner, repo.name, sha)) : "";
		}));
		const version = script?.match(/GLINT_VERSION:-([^}]+)}/)?.[1];
		const configuredVersion = workflow?.match(/^\s+GLINT_VERSION:\s*["']?(v[\d.]+)["']?\s*$/m)?.[1];
		const standardScript = version && /^v\d+\.\d+\.\d+$/.test(version) && script === buildSiteScript(version);
		const incremental = workflow === buildDeployWorkflow(repo.branch, repo.contentFolder, true, version);
		const legacy = workflow === buildDeployWorkflow(repo.branch, repo.contentFolder, false);
		const currentVersion = configuredVersion ?? version;
		const newerRelease = !!version && latestVersion.localeCompare(version, "en", { numeric: true }) > 0;
		const targetVersion = standardScript && (incremental || legacy)
			? (newerRelease ? latestVersion : legacy ? version : undefined)
			: undefined;
		return { remote, version, configuredVersion, currentVersion, latestVersion, targetVersion };
	}

	async upgradeBuildVersion(repo: RepoSettings, reviewedCommit: string, reviewedVersion: string): Promise<string> {
		const { remote, version, targetVersion } = await this.inspectBuildVersion(repo);
		if (remote.baseCommitSha !== reviewedCommit || targetVersion !== reviewedVersion) {
			throw new Error("The build configuration or latest release changed. Check for upgrades again.");
		}
		const upgradeScript = targetVersion !== version;
		const upserts = [{
			repoPath: WORKFLOW_PATH,
			bytes: new TextEncoder().encode(buildDeployWorkflow(repo.branch, repo.contentFolder, true, targetVersion)),
		}];
		const result = await commitFiles(this.api, {
			owner: repo.owner,
			repo: repo.name,
			branch: repo.branch,
			baseCommitSha: remote.baseCommitSha,
			baseTreeSha: remote.baseTreeSha,
			message: upgradeScript ? `Upgrade Glint to ${targetVersion}` : "Enable incremental Glint builds",
			upserts: upgradeScript ? [...upserts, {
				repoPath: BUILD_SCRIPT_PATH,
				bytes: new TextEncoder().encode(buildSiteScript(targetVersion)),
				executable: true,
			}] : upserts,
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
		values: { pageTitle: string; baseUrl: string; disableExplicitPublish?: boolean },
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
