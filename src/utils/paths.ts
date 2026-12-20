import { normalizePath } from "obsidian";
import { NOTE_EXTENSIONS } from "../constants";

export function toRepoPath(contentFolder: string, vaultPath: string): string {
	const folder = trimSlashes(contentFolder);
	const relative = trimSlashes(normalizePath(vaultPath));
	return folder ? `${folder}/${relative}` : relative;
}

export function toVaultPath(contentFolder: string, repoPath: string): string | null {
	const folder = trimSlashes(contentFolder);
	const path = trimSlashes(repoPath);
	if (!folder) return path || null;
	if (path === folder) return null;
	const prefix = `${folder}/`;
	if (!path.startsWith(prefix)) return null;
	return path.slice(prefix.length) || null;
}

export function trimSlashes(value: string): string {
	return value.replace(/^\/+|\/+$/g, "").replace(/\\/g, "/");
}

export function extensionOf(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

export function isNotePath(path: string): boolean {
	return (NOTE_EXTENSIONS as readonly string[]).includes(extensionOf(path));
}

export function isMarkdownPath(path: string): boolean {
	return extensionOf(path) === "md";
}

export function isImagePath(path: string): boolean {
	return ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp"].includes(extensionOf(path));
}

export function isDotPath(path: string): boolean {
	return path
		.split("/")
		.some((segment) => segment.startsWith(".") && segment !== ".");
}

export function isInFolder(path: string, folder: string): boolean {
	const normalizedPath = trimSlashes(path).toLowerCase();
	const normalizedFolder = trimSlashes(folder).toLowerCase();
	if (!normalizedFolder) return false;
	return normalizedPath === normalizedFolder || normalizedPath.startsWith(`${normalizedFolder}/`);
}

export function parentFolder(path: string): string {
	const index = path.lastIndexOf("/");
	return index === -1 ? "" : path.slice(0, index);
}

export function ancestorFolders(path: string): string[] {
	const parts = trimSlashes(path).split("/").filter(Boolean).slice(0, -1);
	const folders: string[] = [];
	let current = "";
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		folders.push(current);
	}
	return folders;
}

export function baseName(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

export function sanitizeRepoName(vaultName: string): string {
	const slug = vaultName
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^[-_.]+|[-_.]+$/g, "")
		.slice(0, 90);
	return slug || "glint-site";
}

export function defaultBaseUrl(owner: string, repo: string): string {
	const host = `${owner.toLowerCase()}.github.io`;
	return repo.toLowerCase() === host ? host : `${host}/${repo}`;
}

export function normalizeBaseUrl(value: string): string | null {
	const raw = value.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
	if (!raw || /\s/.test(raw)) return null;
	if (!/^[a-z0-9.-]+(?::\d+)?(\/[a-z0-9._~%-]+)*$/i.test(raw)) return null;
	if (!raw.includes(".")) return null;
	return raw;
}

export function siteUrlFromBaseUrl(baseUrl: string | undefined): string | null {
	if (!baseUrl) return null;
	const normalized = normalizeBaseUrl(baseUrl);
	return normalized ? `https://${normalized}` : null;
}

export function siteUrlFromRepo(owner: string, repo: string): string | null {
	if (!owner || !repo) return null;
	return `https://${defaultBaseUrl(owner, repo)}`;
}

export function publishUrl(baseUrl: string | undefined, vaultPath: string): string | null {
	const site = siteUrlFromBaseUrl(baseUrl);
	if (!site) return null;
	const slug = simplifySlug(slugifyFilePath(vaultPath));
	if (slug === "/") return `${site}/`;
	const encoded = slug
		.split("/")
		.map((segment) => encodeURIComponent(segment))
		.join("/");
	return `${site}/${encoded}`;
}

export function slugifyFilePath(path: string): string {
	const trimmed = trimSlashes(path);
	const extension = extensionOf(trimmed);
	const suffix = extension ? `.${extension}` : "";
	const withoutSuffix = suffix ? trimmed.slice(0, -suffix.length) : trimmed;
	let slug = withoutSuffix
		.split("/")
		.map((segment) =>
			segment
				.replace(/\s/g, "-")
				.replace(/&/g, "-and-")
				.replace(/%/g, "-percent")
				.replace(/[?#]/g, "")
				.replace(/[<>:"|*]/g, "")
				.toLowerCase(),
		)
		.join("/");
	if (slug.endsWith("_index")) slug = `${slug.slice(0, -6)}index`;
	const segments = slug.split("/");
	if (segments.length >= 2 && segments[segments.length - 1] === segments[segments.length - 2]) {
		segments[segments.length - 1] = "index";
		slug = segments.join("/");
	}
	if (suffix && extension !== "md" && extension !== "html") slug += suffix;
	return slug;
}

export function simplifySlug(slug: string): string {
	const withoutIndex = slug.endsWith("index") ? slug.slice(0, -5) : slug;
	const trimmed = withoutIndex.replace(/^\/+/, "");
	return trimmed || "/";
}
