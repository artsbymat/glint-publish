import { GitHubApi } from "../github/GitHubApi";
import { BUILD_SCRIPT_PATH, CONFIG_PATH, CONFIG_COMMIT_MESSAGE, WORKFLOW_PATH } from "../constants";
import { commitFiles } from "../publish/Publisher";
import { fetchRemoteContent, readBlobText } from "./RemoteTree";
import {
	buildDeployWorkflow, buildSiteScript, GLINT_VERSION, PREVIOUS_GLINT_VERSION,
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
		const remote = await fetchRemoteContent(this.api, repo.owner, repo.name, repo.branch, repo.contentFolder);
		const [script, workflow] = await Promise.all([BUILD_SCRIPT_PATH, WORKFLOW_PATH].map(async (path) => {
			const sha = remote.buildFiles.get(path);
			return sha ? readBlobText(await this.api.getBlob(repo.owner, repo.name, sha)) : "";
		}));
		const version = script?.match(/GLINT_VERSION:-([^}]+)}/)?.[1];
		const upgradeScript = script === buildSiteScript(PREVIOUS_GLINT_VERSION);
		const upgradeWorkflow = workflow === buildDeployWorkflow(repo.branch, repo.contentFolder, false) &&
			(upgradeScript || script === buildSiteScript());
		const configuredVersion = workflow?.match(/^\s+GLINT_VERSION:\s*["']?(v[\d.]+)["']?\s*$/m)?.[1];
		return { remote, version, configuredVersion, canUpgrade: upgradeWorkflow, upgradeScript };
	}

	async upgradeBuildVersion(repo: RepoSettings, reviewedCommit: string): Promise<string> {
		const { remote, canUpgrade, upgradeScript } = await this.inspectBuildVersion(repo);
		if (remote.baseCommitSha !== reviewedCommit || !canUpgrade) {
			throw new Error("The build configuration changed. Check the Glint version again.");
		}
		const upserts = [{
			repoPath: WORKFLOW_PATH,
			bytes: new TextEncoder().encode(buildDeployWorkflow(repo.branch, repo.contentFolder)),
		}];
		const result = await commitFiles(this.api, {
			owner: repo.owner,
			repo: repo.name,
			branch: repo.branch,
			baseCommitSha: remote.baseCommitSha,
			baseTreeSha: remote.baseTreeSha,
			message: upgradeScript ? `Upgrade Glint to ${GLINT_VERSION} with incremental builds` : "Enable incremental Glint builds",
			upserts: upgradeScript ? [...upserts, {
				repoPath: BUILD_SCRIPT_PATH,
				bytes: new TextEncoder().encode(buildSiteScript()),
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
