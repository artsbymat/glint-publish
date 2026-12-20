import { GitHubApi, CreateTreeEntry } from "../github/GitHubApi";
import { bytesToBase64 } from "../utils/format";

export interface PublishUpsert {
	repoPath: string;
	bytes?: Uint8Array;
	read?: () => Promise<Uint8Array>;
	size?: number;
	executable?: boolean;
}

export interface PublishCommitRequest {
	owner: string;
	repo: string;
	branch: string;
	baseCommitSha: string;
	baseTreeSha: string;
	message: string;
	upserts: PublishUpsert[];
	deletions: string[];
	beforeUpdate?: () => Promise<void>;
	onFile?: (repoPath: string, state: "uploading" | "uploaded") => void;
}

export interface PublishCommitResult {
	commitSha: string;
	uploaded: number;
	deleted: number;
}

export const BATCH_MAX_FILES = 500;
export const BATCH_MAX_BYTES = 4_000_000;
export const INLINE_MAX_BYTES = 1_000_000;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const IO_CONCURRENCY = 4;

interface Job {
	upsert: PublishUpsert;
	mode: "100644" | "100755";
	size: number;
}

export async function commitFiles(
	api: GitHubApi,
	request: PublishCommitRequest,
): Promise<PublishCommitResult> {
	if (request.upserts.length + request.deletions.length === 0) {
		throw new Error("Nothing to publish.");
	}

	const jobs: Job[] = request.upserts.map((upsert) => {
		const size = upsert.size ?? upsert.bytes?.byteLength;
		if (size === undefined) {
			throw new Error(`${upsert.repoPath} has neither bytes nor a size.`);
		}
		return {
			upsert,
			mode: upsert.executable ? "100755" : "100644",
			size,
		};
	});
	const oversized = jobs.filter((job) => job.size > MAX_FILE_BYTES);
	if (oversized.length > 0) {
		throw new Error(tooLargeMessage(oversized.map((job) => job.upsert.repoPath)));
	}

	jobs.sort((a, b) => a.upsert.repoPath.localeCompare(b.upsert.repoPath));
	const deletes: CreateTreeEntry[] = request.deletions
		.map((path) => ({ path, mode: "100644" as const, type: "blob" as const, sha: null }))
		.sort((a, b) => a.path.localeCompare(b.path));

	const chunks = chunkJobs(jobs);
	if (chunks.length === 0) chunks.push([]);

	let treeSha = request.baseTreeSha;
	for (let index = 0; index < chunks.length; index += 1) {
		const chunk = chunks[index] ?? [];
		for (const job of chunk) request.onFile?.(job.upsert.repoPath, "uploading");
		const entries = await entriesForChunk(api, request, chunk);
		if (index === 0) entries.push(...deletes);
		treeSha = await applyChunk(api, request, entries, treeSha);
		for (const job of chunk) request.onFile?.(job.upsert.repoPath, "uploaded");
	}

	const commit = await api.createCommit(
		request.owner,
		request.repo,
		request.message,
		treeSha,
		request.baseCommitSha,
	);
	await request.beforeUpdate?.();
	await api.updateBranchRef(request.owner, request.repo, request.branch, commit.sha);
	return {
		commitSha: commit.sha,
		uploaded: request.upserts.length,
		deleted: request.deletions.length,
	};
}

async function entriesForChunk(
	api: GitHubApi,
	request: PublishCommitRequest,
	chunk: readonly Job[],
): Promise<CreateTreeEntry[]> {
	const loaded: Array<{ job: Job; bytes: Uint8Array }> = [];
	let cursor = 0;
	const worker = async (): Promise<void> => {
		while (cursor < chunk.length) {
			const job = chunk[cursor];
			cursor += 1;
			if (!job) continue;
			loaded.push({ job, bytes: await readUpsert(job.upsert) });
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(IO_CONCURRENCY, chunk.length) }, () => worker()),
	);
	loaded.sort((a, b) => a.job.upsert.repoPath.localeCompare(b.job.upsert.repoPath));

	const entries: CreateTreeEntry[] = [];
	const binary: Array<{ job: Job; bytes: Uint8Array }> = [];
	for (const item of loaded) {
		const text = inlineText(item.bytes);
		if (text === null) {
			binary.push(item);
			continue;
		}
		entries.push({
			path: item.job.upsert.repoPath,
			mode: item.job.mode,
			type: "blob",
			content: text,
		});
	}

	let blobCursor = 0;
	const uploader = async (): Promise<void> => {
		while (blobCursor < binary.length) {
			const item = binary[blobCursor];
			blobCursor += 1;
			if (!item) continue;
			const blob = await api.createBlob(
				request.owner,
				request.repo,
				bytesToBase64(item.bytes),
			);
			entries.push({
				path: item.job.upsert.repoPath,
				mode: item.job.mode,
				type: "blob",
				sha: blob.sha,
			});
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(IO_CONCURRENCY, binary.length) }, () => uploader()),
	);
	entries.sort((a, b) => a.path.localeCompare(b.path));
	return entries;
}

async function readUpsert(upsert: PublishUpsert): Promise<Uint8Array> {
	if (upsert.bytes) return upsert.bytes;
	if (!upsert.read) throw new Error(`${upsert.repoPath} has no content to publish.`);
	return upsert.read();
}

async function applyChunk(
	api: GitHubApi,
	request: PublishCommitRequest,
	entries: CreateTreeEntry[],
	baseTree: string,
): Promise<string> {
	if (entries.length === 0) return baseTree;
	try {
		const tree = await api.createTree(request.owner, request.repo, baseTree, entries);
		return tree.sha;
	} catch (error) {
		if (!isPayloadError(error)) throw error;
		if (entries.length > 1) {
			const middle = Math.ceil(entries.length / 2);
			const first = await applyChunk(api, request, entries.slice(0, middle), baseTree);
			return applyChunk(api, request, entries.slice(middle), first);
		}
		const entry = entries[0];
		if (!entry || entry.content === undefined) throw error;
		const blob = await api.createBlob(
			request.owner,
			request.repo,
			bytesToBase64(new TextEncoder().encode(entry.content)),
		);
		const tree = await api.createTree(request.owner, request.repo, baseTree, [
			{ path: entry.path, mode: entry.mode, type: "blob", sha: blob.sha },
		]);
		return tree.sha;
	}
}

export function chunkJobs(jobs: readonly Job[]): Job[][] {
	const chunks: Job[][] = [];
	let current: Job[] = [];
	let bytes = 0;
	for (const job of jobs) {
		const weight = Math.min(job.size, INLINE_MAX_BYTES);
		const full = current.length >= BATCH_MAX_FILES;
		const heavy = bytes + weight > BATCH_MAX_BYTES;
		if (current.length > 0 && (full || heavy)) {
			chunks.push(current);
			current = [];
			bytes = 0;
		}
		current.push(job);
		bytes += weight;
	}
	if (current.length > 0) chunks.push(current);
	return chunks;
}

export function inlineText(bytes: Uint8Array): string | null {
	if (bytes.byteLength === 0) return "";
	if (bytes.byteLength > INLINE_MAX_BYTES) return null;
	for (const byte of bytes) {
		if (byte === 0) return null;
	}
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
	const back = new TextEncoder().encode(text);
	if (back.byteLength !== bytes.byteLength) return null;
	for (let index = 0; index < bytes.byteLength; index += 1) {
		if (back[index] !== bytes[index]) return null;
	}
	return text;
}

function isPayloadError(error: unknown): boolean {
	if (typeof error !== "object" || error === null || !("status" in error)) return false;
	const status = (error as { status: number }).status;
	return status === 413 || status === 422;
}

function tooLargeMessage(paths: readonly string[]): string {
	const names = paths.slice(0, 3).join(", ");
	const more = paths.length > 3 ? ` and ${paths.length - 3} more` : "";
	return `GitHub rejects files larger than 50 MB. Exclude or shrink these files: ${names}${more}.`;
}
