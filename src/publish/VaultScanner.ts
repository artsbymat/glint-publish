import { assets, scanAssets } from "../site/Customization";
import { App, TFile } from "obsidian";
import { HashCache } from "../utils/cache";
import { isDotPath, isInFolder, isNotePath } from "../utils/paths";
import { gitBlobSha } from "./BlobHash";
import { LocalFile } from "./DiffEngine";
import { resolveSelection } from "./SelectionRules";
import { FilterSettings } from "../settings";

export interface ScanResult {
	files: LocalFile[];
	referenced: Set<string>;
}

export interface ScanProgress {
	done: number;
	total: number;
	path: string;
}

/** Hashes saved together. A cancelled first scan repeats at most this many files. */
const HASH_BATCH = 200;

export class VaultScanner {
	constructor(
		private readonly app: App,
		private readonly filters: FilterSettings,
		private readonly cache: HashCache,
	) {}

	async scan(remotePaths: ReadonlySet<string>, onProgress?: (progress: ScanProgress) => void): Promise<ScanResult> {
		const { vault } = this.app;
		const allFiles = vault.getFiles().filter((file) =>
			!assets.has(file.path) && !isDotPath(file.path) && !isInFolder(file.path, vault.configDir),
		);
		const referenced = collectReferencedPaths(this.app, allFiles);
		const candidates = allFiles.filter((file) => {
			if (isNotePath(file.path)) return true;
			return referenced.has(file.path) || remotePaths.has(file.path);
		});

		const files: LocalFile[] = [];
		let done = 0;
		const cached = await this.cache.getMany(
			candidates.map((file) => ({
				path: file.path,
				mtime: file.stat.mtime,
				size: file.stat.size,
			})),
		);
		const hashed: { path: string; mtime: number; size: number; sha: string }[] = [];
		for (let index = 0; index < candidates.length; index += 1) {
			const file = candidates[index];
			if (!file) continue;
			let sha = cached[index];
			if (!sha) {
				const { mtime, size } = file.stat;
				sha = await gitBlobSha(await this.readBytes(file));
				hashed.push({ path: file.path, mtime, size, sha });
				if (hashed.length >= HASH_BATCH) await this.cache.setMany(hashed.splice(0));
			}
			const frontmatter = this.frontmatter(file);
			files.push({
				path: file.path,
				kind: isNotePath(file.path) ? "note" : "attachment",
				blobSha: sha,
				size: file.stat.size,
				frontmatter,
				resolved: resolveSelection(file.path, frontmatter, this.filters),
			});
			done += 1;
			onProgress?.({ done, total: candidates.length, path: file.path });
		}
		await this.cache.setMany(hashed);
		for (const asset of await scanAssets(vault)) {
			files.push({ ...asset, resolved: resolveSelection(asset.path, undefined, this.filters) });
		}
		return { files, referenced };
	}

	async readBytes(file: TFile): Promise<Uint8Array> {
		return new Uint8Array(await this.app.vault.readBinary(file));
	}

	private frontmatter(file: TFile): Record<string, unknown> | undefined {
		const cache = this.app.metadataCache.getFileCache(file);
		const frontmatter = cache?.frontmatter;
		if (!frontmatter || typeof frontmatter !== "object") return undefined;
		return frontmatter;
	}
}

function collectReferencedPaths(app: App, files: TFile[]): Set<string> {
	const existing = new Set(files.map((file) => file.path));
	const referenced = new Set<string>();
	const links = app.metadataCache.resolvedLinks;
	for (const targets of Object.values(links)) {
		for (const target of Object.keys(targets)) {
			if (existing.has(target)) referenced.add(target);
		}
	}
	return referenced;
}
