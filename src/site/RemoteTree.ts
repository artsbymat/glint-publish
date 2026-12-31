import { assets, vaultNames } from "./Customization";
import { GitHubApi, GitHubBlob } from "../github/GitHubApi";
import { BUILD_SCRIPT_PATH, CONFIG_PATH, WORKFLOW_PATH } from "../constants";
import { VERSION_PATH } from "./GlintProject";
import { RemoteFile } from "../publish/DiffEngine";
import { isDotPath, toVaultPath } from "../utils/paths";
import { base64ToText } from "./base64Text";

export interface ConfigSnapshot {
	path: string;
	sha: string;
	text: string;
}

export interface RemoteContent {
	baseCommitSha: string;
	baseTreeSha: string;
	files: Map<string, RemoteFile>;
	config: ConfigSnapshot | null;
	repoPaths: Set<string>;
	buildFiles: Map<string, string>;
	themeFiles?: Map<string, string>;
}

export class RemoteTreeError extends Error {}

export async function fetchRemoteContent(
	api: GitHubApi,
	owner: string,
	repo: string,
	branch: string,
	contentFolder: string,
	customization = false,
): Promise<RemoteContent> {
	if (customization && [...assets.values()].some(path => toVaultPath(contentFolder, path) !== null)) {
		throw new RemoteTreeError("Choose a notes folder outside the site customization paths.");
	}
	const ref = await api.getBranch(owner, repo, branch);
	const baseCommitSha = ref.commit.sha;
	const baseTreeSha = ref.commit.commit.tree.sha;
	const tree = await api.getTree(owner, repo, baseTreeSha);
	if (tree.truncated) {
		throw new RemoteTreeError(
			"This repository is too large for GitHub's tree API. Choose a smaller repository.",
		);
	}
	const files = new Map<string, RemoteFile>();
	const repoPaths = new Set<string>();
	const themeFiles = new Map<string, string>();
	const buildFiles = new Map<string, string>();
	let configEntry: { sha: string } | null = null;
	for (const entry of tree.tree) {
		if (entry.type !== "blob") continue;
		repoPaths.add(entry.path);
		if (/^themes\/[^/]+\/theme\.yaml$/.test(entry.path)) themeFiles.set(entry.path, entry.sha);
		if (entry.path === BUILD_SCRIPT_PATH || entry.path === WORKFLOW_PATH || entry.path === VERSION_PATH) {
			buildFiles.set(entry.path, entry.sha);
		}
		if (entry.path === CONFIG_PATH) {
			configEntry = { sha: entry.sha };
			continue;
		}
		const contentPath = toVaultPath(contentFolder, entry.path);
		const asset = customization ? vaultNames.get(entry.path) : undefined;
		if (customization && contentPath && assets.has(contentPath)) {
			throw new RemoteTreeError("Content overlaps a reserved Glint customization path: " + entry.path + ". Rename the content file before publishing.");
		}
		const vaultPath = asset ?? contentPath;
		if (!vaultPath || isDotPath(vaultPath)) continue;
		files.set(vaultPath, { path: vaultPath, blobSha: entry.sha });
	}
	let config: ConfigSnapshot | null = null;
	if (configEntry) {
		const blob = await api.getBlob(owner, repo, configEntry.sha);
		config = {
			path: CONFIG_PATH,
			sha: configEntry.sha,
			text: readBlobText(blob),
		};
	}
	return { baseCommitSha, baseTreeSha, files, config, repoPaths, buildFiles, themeFiles };
}

export function readBlobText(blob: GitHubBlob): string {
	if (blob.encoding === "base64") return base64ToText(blob.content);
	return blob.content;
}
