import type { Vault } from "obsidian";
import { toRepoPath } from "../utils/paths";
import { gitBlobSha } from "../publish/BlobHash";

export const icon = "glint-icon.png";
export const assets = new Map([
	["glint.css", "assets/styles/glint.css"],
	["glint.js", "assets/scripts/glint.js"],
	[icon, "assets/images/icon.png"],
]);
export const vaultNames = new Map([...assets].map(([name, path]) => [path, name]));

export function destination(folder: string, name: string): string {
	return assets.get(name) ?? toRepoPath(folder, name);
}

// Obsidian can hide CSS and JS from the vault index.
export async function readLocal(vault: Vault, path: string): Promise<Uint8Array> {
	if (assets.has(path)) return new Uint8Array(await vault.adapter.readBinary(path));
	const file = vault.getFileByPath(path);
	if (!file) throw new Error(path + " is no longer in the vault.");
	return new Uint8Array(await vault.readBinary(file));
}

export async function assetKey(vault: Vault): Promise<string> {
	return JSON.stringify(await Promise.all([...assets.keys()].map(path => vault.adapter.stat(path))));
}

export async function scanAssets(vault: Vault) {
	const files = [];
	for (const path of assets.keys()) {
		if (!await vault.adapter.exists(path)) continue;
		const bytes = await readLocal(vault, path);
		files.push({ path, kind: "attachment" as const, resolved: "candidate" as const,
			size: bytes.length, blobSha: await gitBlobSha(bytes) });
	}
	return files;
}

export async function validateIcon(bytes: Uint8Array): Promise<void> {
	if (![137,80,78,71,13,10,26,10].every((n,i) => bytes[i] === n)) throw new Error("Choose a PNG image.");
	const url = URL.createObjectURL(new Blob([bytes.slice()], { type: "image/png" }));
	try {
		const image = new Image();
		image.src = url;
		await image.decode();
		if (image.naturalWidth !== image.naturalHeight) throw new Error("Choose a square PNG image.");
	} finally { URL.revokeObjectURL(url); }
}
