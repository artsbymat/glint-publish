import { extensionOf, parentFolder, trimSlashes } from "../utils/paths";

const WIKILINK = /!?\[\[([^\]]+)\]\]/g;
const MARKDOWN_LINK = /!?\[[^\]]*\]\(([^)]+)\)/g;

export function extractLinkTargets(content: string): string[] {
	const targets = new Set<string>();
	for (const match of content.matchAll(WIKILINK)) {
		const raw = match[1];
		if (!raw) continue;
		const target = raw.split("|")[0]?.split("#")[0]?.trim();
		if (target) targets.add(target);
	}
	for (const match of content.matchAll(MARKDOWN_LINK)) {
		const raw = match[1]?.trim();
		if (!raw) continue;
		let target = raw;
		if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1);
		target = target.split(/\s+["']/)[0]?.split("#")[0]?.trim() ?? "";
		if (!target || target.startsWith("#")) continue;
		if (/^(?:https?:|mailto:|tel:|data:|obsidian:)/i.test(target)) continue;
		targets.add(target);
	}
	return [...targets];
}

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function normalizeCandidate(value: string): string {
	return trimSlashes(value).split("/").filter(Boolean).join("/");
}

function joinRelative(sourcePath: string, target: string): string {
	const folder = parentFolder(sourcePath);
	const parts = `${folder ? `${folder}/` : ""}${target}`.split("/");
	const result: string[] = [];
	for (const part of parts) {
		if (!part || part === ".") continue;
		if (part === "..") {
			result.pop();
			continue;
		}
		result.push(part);
	}
	return result.join("/");
}

function findBySuffix(paths: readonly string[], candidate: string): string | undefined {
	const normalized = candidate.toLowerCase();
	const direct = paths.find((path) => path.toLowerCase() === normalized);
	if (direct) return direct;
	return paths.find((path) => path.toLowerCase().endsWith(`/${normalized}`));
}

export function resolveLinkPath(
	target: string,
	sourcePath: string,
	vaultPaths: readonly string[],
): string | null {
	const rawTarget = safeDecode(target.trim().replace(/^<|>$/g, ""));
	if (!rawTarget) return null;
	const clean = rawTarget.split("#")[0]?.split("?")[0]?.trim() ?? "";
	if (!clean) return null;

	const candidates: string[] = [];
	if (clean.startsWith("/")) {
		candidates.push(normalizeCandidate(clean));
	} else {
		candidates.push(joinRelative(sourcePath, clean));
		candidates.push(normalizeCandidate(clean));
	}

	const hasExtension = Boolean(extensionOf(clean));
	for (const candidate of [...candidates]) {
		if (!hasExtension) {
			candidates.push(`${candidate}.md`);
			candidates.push(`${candidate}.canvas`);
			candidates.push(`${candidate}.base`);
		}
	}

	for (const candidate of candidates) {
		const found = findBySuffix(vaultPaths, candidate);
		if (found) return found;
	}
	return null;
}

export interface ResolvedLinks {
	notes: string[];
	attachments: string[];
}

export function classifyLinkedPaths(paths: readonly string[]): ResolvedLinks {
	const notes: string[] = [];
	const attachments: string[] = [];
	for (const path of paths) {
		if (["md", "canvas", "base"].includes(extensionOf(path))) notes.push(path);
		else attachments.push(path);
	}
	return { notes, attachments };
}
