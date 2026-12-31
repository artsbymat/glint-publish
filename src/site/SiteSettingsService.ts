import { parseDocument } from "yaml";
import { GitHubApi } from "../github/GitHubApi";
import { BUILD_SCRIPT_PATH, CONFIG_PATH, WORKFLOW_PATH } from "../constants";
import { SITE_FEATURES, supportsFeature } from "./SiteFeatures";
import { fetchRemoteContent, readBlobText, RemoteContent } from "./RemoteTree";
import {
	buildDeployWorkflow, buildSiteScript, VERSION_PATH,
	readConfigFeatures, readConfigValues, pendingConfigText,
} from "./GlintProject";
import { PendingSite, RepoSettings } from "../settings";

export interface LoadedConfig {
	themeName?: string;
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
		return { ...values, themeName: configThemeName(remote.config.text), exists: true, version, features: readConfigFeatures(remote.config.text, version) };
	}

	/** What a local build needs to match the live one. */
	async loadBuild(repo: RepoSettings): Promise<{ config: string; version: string | null; loadTheme: (name: string) => Promise<string | undefined> }> {
		const remote = await fetchRemoteContent(this.api, repo.owner, repo.name, repo.branch, repo.contentFolder);
		if (!remote.config) throw new Error(`No ${CONFIG_PATH} found in this repository.`);
		return {
			config: remote.config.text,
			version: await this.readVersion(repo, remote),
			loadTheme: async name => {
				const path = themePath(name);
				const sha = remote.themeFiles?.get(path);
				if (!sha) return;
				const file = await this.api.getBlob(repo.owner, repo.name, sha);
				return readBlobText(file);
			},
		};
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
		return { remote, latestVersion, ...await this.upgradeTarget(repo, remote, latestVersion) };
	}

	private async upgradeTarget(repo: RepoSettings, remote: RemoteContent, latestVersion: string) {
		const { script, workflow, pin, version, configuredVersion } = await this.readBuildFiles(repo, remote);
		const standardScript = version && /^v\d+\.\d+\.\d+$/.test(version) && script === buildSiteScript(pin ? undefined : version);
		const incremental = workflow === buildDeployWorkflow(repo.branch, repo.contentFolder, true, pin ? undefined : version);
		const legacy = workflow === buildDeployWorkflow(repo.branch, repo.contentFolder, false);
		const currentVersion = configuredVersion ?? version;
		const newerRelease = !!version && latestVersion.localeCompare(version, "en", { numeric: true }) > 0;
		const targetVersion = standardScript && (incremental || legacy)
			? (newerRelease ? latestVersion : !pin && latestVersion === version ? version : undefined)
			: undefined;
		return { migrate: !pin, version, configuredVersion, currentVersion, targetVersion };
	}

	async prepareChanges(repo: RepoSettings, remote: RemoteContent, values: PendingSite) {
		if (!remote.config) throw new Error(`No ${CONFIG_PATH} found in this repository.`);
		const encode = (text: string) => new TextEncoder().encode(text);
		const upserts: { repoPath: string; bytes: Uint8Array; executable?: boolean }[] = [];
		if (values.configDraft && values.configDraft.base !== remote.config.text) {
			throw new Error("The repository configuration changed. Reopen the configuration editor in Settings.");
		}
		const features = new Map(Object.entries(values.features ?? {}));
		const gated = SITE_FEATURES.filter(feature => feature.since && features.has(feature.key));
		if (gated.length) {
			const version = values.upgrade ?? await this.readVersion(repo, remote);
			const old = gated.find(feature => !supportsFeature(feature, version));
			if (old) throw new Error(`${old.name} needs Glint ${old.since} or later. Upgrade Glint first.`);
		}
		if (values.upgrade) {
			const build = await this.upgradeTarget(repo, remote, values.upgrade);
			if (build.targetVersion !== values.upgrade && build.currentVersion !== values.upgrade) {
				throw new Error("The build files changed. Review the Glint upgrade in Settings.");
			}
			if (build.migrate && build.targetVersion === values.upgrade) {
				upserts.push(
					{ repoPath: WORKFLOW_PATH, bytes: encode(buildDeployWorkflow(repo.branch, repo.contentFolder)) },
					{ repoPath: BUILD_SCRIPT_PATH, bytes: encode(buildSiteScript()), executable: true },
				);
			}
			if (build.targetVersion === values.upgrade) upserts.push({ repoPath: VERSION_PATH, bytes: encode(values.upgrade + "\n") });
		}
		const text = pendingConfigText(remote.config.text, values);
		if (values.customTheme && values.themeName) {
			upserts.push({ repoPath: themePath(values.themeName), bytes: encode(values.customTheme) });
		}
		return { text, upserts: [{ repoPath: CONFIG_PATH, bytes: encode(text) }, ...upserts] };
	}
}

export function configThemeName(text: string): string {
	const name = parseDocument(text).getIn(["configuration", "theme", "name"]);
	return typeof name === "string" && /^[a-zA-Z0-9_-]+$/.test(name) ? name : "default";
}

export function themePath(name: string): string {
	return `themes/${name}/theme.yaml`;
}
