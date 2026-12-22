import { isNotePath } from "../utils/paths";
import { ResolvedSelection } from "./SelectionRules";

export type FileKind = "note" | "attachment";

export interface LocalFile {
	path: string;
	kind: FileKind;
	blobSha: string;
	size: number;
	frontmatter?: Record<string, unknown>;
	resolved: ResolvedSelection;
}

export interface RemoteFile {
	path: string;
	blobSha: string;
}

export type Bucket = "changed" | "new" | "deleted" | "unchanged";

export interface DiffItem {
	path: string;
	bucket: Bucket;
	kind: FileKind;
	blobSha?: string;
	remoteSha?: string;
	resolved: ResolvedSelection;
	defaultChecked: boolean;
	reason?: string;
}

export interface DiffBudget {
	changed: DiffItem[];
	new: DiffItem[];
	deleted: DiffItem[];
	unchanged: DiffItem[];
}

export interface DiffInput {
	local: Iterable<LocalFile>;
	remote: Iterable<RemoteFile>;
	referenced?: Iterable<string>;
}

export function classifyFiles(input: DiffInput): DiffBudget {
	const local = new Map<string, LocalFile>();
	for (const file of input.local) local.set(file.path, file);
	const remote = new Map<string, RemoteFile>();
	for (const file of input.remote) remote.set(file.path, file);
	const referenced = new Set(input.referenced ?? []);
	const result: DiffBudget = { changed: [], new: [], deleted: [], unchanged: [] };
	const seen = new Set<string>();

	for (const file of local.values()) {
		const remoteFile = remote.get(file.path);
		if (file.resolved === "excluded") {
			if (remoteFile) {
				seen.add(file.path);
				result.deleted.push({
					path: file.path,
					bucket: "deleted",
					kind: file.kind,
					remoteSha: remoteFile.blobSha,
					resolved: file.resolved,
					defaultChecked: false,
					reason: "Excluded locally",
				});
			}
			continue;
		}

		const visibleAttachment = file.kind === "note" || referenced.has(file.path) || Boolean(remoteFile);
		if (!visibleAttachment) continue;
		seen.add(file.path);

		if (!remoteFile) {
			result.new.push({
				path: file.path,
				bucket: "new",
				kind: file.kind,
				blobSha: file.blobSha,
				resolved: file.resolved,
				defaultChecked: file.resolved === "included",
				reason: file.kind === "attachment" ? "Linked file" : undefined,
			});
			continue;
		}

		if (remoteFile.blobSha !== file.blobSha) {
			result.changed.push({
				path: file.path,
				bucket: "changed",
				kind: file.kind,
				blobSha: file.blobSha,
				remoteSha: remoteFile.blobSha,
				resolved: file.resolved,
				defaultChecked: file.kind === "note" || file.resolved === "included",
			});
			continue;
		}

		result.unchanged.push({
			path: file.path,
			bucket: "unchanged",
			kind: file.kind,
			blobSha: file.blobSha,
			remoteSha: remoteFile.blobSha,
			resolved: file.resolved,
			defaultChecked: false,
			reason: "Live and identical",
		});
	}

	for (const file of remote.values()) {
		if (seen.has(file.path)) continue;
		result.deleted.push({
			path: file.path,
			bucket: "deleted",
			kind: isNotePath(file.path) ? "note" : "attachment",
			remoteSha: file.blobSha,
			resolved: "candidate",
			defaultChecked: false,
			reason: "Missing locally",
		});
	}

	const byPath = (a: DiffItem, b: DiffItem): number => a.path.localeCompare(b.path);
	result.changed.sort(byPath);
	result.new.sort(byPath);
	result.deleted.sort(byPath);
	result.unchanged.sort(byPath);
	return result;
}

export function bucketTotal(budget: DiffBudget): number {
	return budget.changed.length + budget.new.length + budget.deleted.length + budget.unchanged.length;
}

export function sectionEntries(budget: DiffBudget): Array<[Bucket, DiffItem[]]> {
	return [
		["changed", budget.changed],
		["new", budget.new],
		["deleted", budget.deleted],
		["unchanged", budget.unchanged],
	];
}

export function pendingHomepageUploads(budget: DiffBudget, pending: readonly string[] = [], quickPath?: string): string[] {
	if (quickPath && !pending.includes(quickPath)) return [];
	return pending.filter(path => {
		const item = findItem(budget, path);
		return item && (item.bucket === "new" || item.bucket === "changed") && item.resolved !== "excluded";
	});
}

export function defaultSelection(budget: DiffBudget): Set<string> {
	const selected = new Set<string>();
	for (const items of Object.values(budget) as DiffItem[][]) {
		for (const item of items) {
			if (item.defaultChecked) selected.add(item.path);
		}
	}
	return selected;
}

export function selectionSummary(budget: DiffBudget, selected: ReadonlySet<string>): string {
	const total = bucketTotal(budget);
	const count = [...selected].filter((path) => hasPath(budget, path)).length;
	return `${count}/${total} selected`;
}

export function hasPath(budget: DiffBudget, path: string): boolean {
	return (
		budget.changed.some((item) => item.path === path) ||
		budget.new.some((item) => item.path === path) ||
		budget.deleted.some((item) => item.path === path) ||
		budget.unchanged.some((item) => item.path === path)
	);
}

export function findItem(budget: DiffBudget, path: string): DiffItem | undefined {
	for (const items of Object.values(budget) as DiffItem[][]) {
		const match = items.find((item) => item.path === path);
		if (match) return match;
	}
	return undefined;
}
