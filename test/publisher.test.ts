import { describe, expect, it, vi } from "vitest";
import { GitHubApi, CreateTreeEntry } from "../src/github/GitHubApi";
import {
	BATCH_MAX_FILES,
	IO_CONCURRENCY,
	commitFiles,
	inlineText,
	MAX_FILE_BYTES,
} from "../src/publish/Publisher";

interface TreeCall {
	baseTree: string;
	entries: CreateTreeEntry[];
}

function fakeApi(options: { failTree?: (entries: CreateTreeEntry[]) => boolean } = {}) {
	const blobs: string[] = [];
	const trees: TreeCall[] = [];
	let commitCalls = 0;
	let refCalls = 0;
	let shaCounter = 0;
	const nextSha = () => `sha${(shaCounter += 1)}`;

	const api = {
		createBlob: vi.fn(async (_owner: string, _repo: string, content: string) => {
			blobs.push(content);
			return { sha: nextSha() };
		}),
		createTree: vi.fn(async (_owner: string, _repo: string, baseTree: string, entries: CreateTreeEntry[]) => {
			if (options.failTree?.(entries)) {
				throw Object.assign(new Error("payload too large"), { status: 422 });
			}
			trees.push({ baseTree, entries });
			return { sha: nextSha() };
		}),
		createCommit: vi.fn(async () => {
			commitCalls += 1;
			return { sha: "commit-sha", commit: { message: "m" } };
		}),
		updateBranchRef: vi.fn(async () => {
			refCalls += 1;
			return { ref: "refs/heads/main", object: { sha: "commit-sha", type: "commit" } };
		}),
	} as unknown as GitHubApi;

	return {
		api,
		blobs,
		trees,
		counts: () => ({ commits: commitCalls, refs: refCalls }),
	};
}

function request(
	upserts: Array<{ repoPath: string; bytes?: Uint8Array; size?: number; read?: () => Promise<Uint8Array> }>,
	deletions: string[] = [],
) {
	return {
		owner: "owner",
		repo: "repo",
		branch: "main",
		baseCommitSha: "base-commit",
		baseTreeSha: "base-tree",
		message: "Publish notes",
		upserts,
		deletions,
	};
}

const md = (text: string) => new TextEncoder().encode(text);

describe("inline text detection", () => {
	it("keeps utf-8 text inline", () => {
		expect(inlineText(md("# Judul\n\nIsi catatan."))).toBe("# Judul\n\nIsi catatan.");
	});

	it("rejects binary bytes so they keep the blob route", () => {
		expect(inlineText(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d]))).toBeNull();
	});

	it("rejects invalid utf-8 instead of mangling it", () => {
		expect(inlineText(new Uint8Array([0xff, 0xfe, 0x41]))).toBeNull();
	});

	it("treats an empty file as empty text, not a blob", () => {
		expect(inlineText(new Uint8Array())).toBe("");
	});
});

describe("batched publish", () => {
	it("sends 1000 small notes in a handful of tree requests, not 1000 blobs", async () => {
		const { api, blobs, trees } = fakeApi();
		const upserts = Array.from({ length: 1000 }, (_, index) => ({
			repoPath: `content/notes/note-${String(index).padStart(4, "0")}.md`,
			bytes: md(`# Note ${index}\n\nBody text.\n`),
		}));

		const result = await commitFiles(api, request(upserts));

		expect(result.uploaded).toBe(1000);
		expect(blobs).toHaveLength(0);
		expect(trees.length).toBeLessThanOrEqual(Math.ceil(1000 / BATCH_MAX_FILES) + 1);
		expect(api.createBlob).not.toHaveBeenCalled();
		const entries = trees.flatMap((call) => call.entries);
		expect(entries).toHaveLength(1000);
		for (const entry of entries) {
			expect(entry.content).toBeTypeOf("string");
			expect(entry.sha).toBeUndefined();
		}
	});

	it("chains chunk trees so later chunks build on earlier ones", async () => {
		const { api, trees } = fakeApi();
		const upserts = Array.from({ length: BATCH_MAX_FILES + 50 }, (_, index) => ({
			repoPath: `content/n/${index}.md`,
			bytes: md(`note ${index}`),
		}));

		await commitFiles(api, request(upserts));

		expect(trees.length).toBe(2);
		expect(trees[0]?.baseTree).toBe("base-tree");
		expect(trees[1]?.baseTree).toBe("sha1");
	});

	it("uploads a 12 MB attachment as a blob and references its sha", async () => {
		const { api, blobs, trees } = fakeApi();
		const big = new Uint8Array(12 * 1024 * 1024);
		big.set([0x89, 0x50, 0x4e, 0x47]);
		const upserts = [
			{ repoPath: "content/assets/big.png", bytes: big },
			{ repoPath: "content/notes/a.md", bytes: md("# A") },
		];

		await commitFiles(api, request(upserts));

		expect(blobs).toHaveLength(1);
		const entries = trees.flatMap((call) => call.entries);
		const attachment = entries.find((entry) => entry.path === "content/assets/big.png");
		const note = entries.find((entry) => entry.path === "content/notes/a.md");
		expect(attachment?.sha).toBeTypeOf("string");
		expect(attachment?.content).toBeUndefined();
		expect(note?.content).toBe("# A");
	});

	it("sends deletions as sha null", async () => {
		const { api, trees } = fakeApi();
		await commitFiles(
			api,
			request([{ repoPath: "content/a.md", bytes: md("a") }], ["content/old.md"]),
		);
		const deleted = trees
			.flatMap((call) => call.entries)
			.find((entry) => entry.path === "content/old.md");
		expect(deleted?.sha).toBeNull();
	});

	it("splits a chunk GitHub rejects and still commits once", async () => {
		let failures = 0;
		const { api, trees, counts } = fakeApi({
			failTree: (entries) => {
				if (entries.length > 50 && failures < 2) {
					failures += 1;
					return true;
				}
				return false;
			},
		});
		const upserts = Array.from({ length: 200 }, (_, index) => ({
			repoPath: `content/n/${index}.md`,
			bytes: md(`note ${index}`),
		}));

		const result = await commitFiles(api, request(upserts));

		expect(failures).toBeGreaterThan(0);
		expect(result.commitSha).toBe("commit-sha");
		expect(counts()).toEqual({ commits: 1, refs: 1 });
		expect(trees.flatMap((call) => call.entries)).toHaveLength(200);
	});

	it("fails before uploading anything when one file exceeds 50 MB", async () => {
		const { api } = fakeApi();
		const huge = new Uint8Array(MAX_FILE_BYTES + 1);
		await expect(
			commitFiles(api, request([{ repoPath: "content/huge.zip", bytes: huge }])),
		).rejects.toThrow(/larger than 50 MB/);
		expect(api.createBlob).not.toHaveBeenCalled();
		expect(api.createTree).not.toHaveBeenCalled();
	});

	it("leaves the branch alone when a blob upload fails", async () => {
		const { api, counts } = fakeApi();
		(api.createBlob as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			Object.assign(new Error("boom"), { status: 500 }),
		);
		await expect(
			commitFiles(api, request([{ repoPath: "content/a.png", bytes: new Uint8Array([0, 1]) }])),
		).rejects.toThrow("boom");
		expect(counts()).toEqual({ commits: 0, refs: 0 });
	});

	it("reports progress per file for inline and blob uploads", async () => {
		const { api } = fakeApi();
		const seen: string[] = [];
		await commitFiles(api, {
			...request([
				{ repoPath: "content/a.md", bytes: md("a") },
				{ repoPath: "content/b.png", bytes: new Uint8Array([0, 1, 2]) },
			]),
			onFile: (path, state) => seen.push(`${path}:${state}`),
		});
		expect(seen).toEqual(
			expect.arrayContaining([
				"content/a.md:uploading",
				"content/a.md:uploaded",
				"content/b.png:uploading",
				"content/b.png:uploaded",
			]),
		);
	});

	it("keeps blob concurrency bounded", async () => {
		let active = 0;
		let peak = 0;
		const { api } = fakeApi();
		(api.createBlob as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			active += 1;
			peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 5));
			active -= 1;
			return { sha: `blob-${active}` };
		});
		const upserts = Array.from({ length: 20 }, (_, index) => ({
			repoPath: `content/bin/${index}.png`,
			bytes: new Uint8Array([0, index]),
		}));
		await commitFiles(api, request(upserts));
		expect(peak).toBeLessThanOrEqual(IO_CONCURRENCY);
	});

	it("refuses to publish nothing", async () => {
		const { api } = fakeApi();
		await expect(commitFiles(api, request([]))).rejects.toThrow("Nothing to publish.");
	});

	it("publishes deletions alone, with no upserts", async () => {
		const { api, trees, counts } = fakeApi();
		const result = await commitFiles(api, request([], ["content/a.md", "content/b.md"]));
		expect(result.deleted).toBe(2);
		expect(counts()).toEqual({ commits: 1, refs: 1 });
		const entries = trees.flatMap((call) => call.entries);
		expect(entries).toHaveLength(2);
		expect(entries.every((entry) => entry.sha === null)).toBe(true);
	});

	it("reads lazily per chunk instead of holding every file at once", async () => {
		const { api, trees } = fakeApi();
		let openReads = 0;
		let peakReads = 0;
		let reads = 0;
		const upserts = Array.from({ length: 1500 }, (_, index) => ({
			repoPath: `content/n/${index}.md`,
			size: 40,
			read: async () => {
				reads += 1;
				openReads += 1;
				peakReads = Math.max(peakReads, openReads);
				await new Promise((resolve) => setTimeout(resolve, 1));
				openReads -= 1;
				return md(`note ${index}`);
			},
		}));

		await commitFiles(api, request(upserts));

		expect(reads).toBe(1500);
		expect(peakReads).toBeLessThanOrEqual(IO_CONCURRENCY);
		expect(trees.flatMap((call) => call.entries)).toHaveLength(1500);
	});

	it("plans 10,000 notes into a bounded number of requests", async () => {
		const { api, trees } = fakeApi();
		const upserts = Array.from({ length: 10_000 }, (_, index) => ({
			repoPath: `content/notes/${index}.md`,
			bytes: md(`# Note ${index}\n\nSome body text for the note.\n`),
		}));

		const result = await commitFiles(api, request(upserts));

		expect(result.uploaded).toBe(10_000);
		const requests = trees.length + 2;
		expect(requests).toBeLessThan(60);
		expect(api.createBlob).not.toHaveBeenCalled();
		expect(trees.flatMap((call) => call.entries)).toHaveLength(10_000);
	});
});

it("leaves the branch untouched when the publish precondition changes", async () => {
	const { api, counts } = fakeApi();
	await expect(commitFiles(api, {
		...request([{ repoPath: "content/a.md", bytes: md("reviewed") }]),
		beforeUpdate: async () => { throw new Error("Branch changed"); },
	})).rejects.toThrow("Branch changed");
	expect(counts()).toEqual({ commits: 1, refs: 0 });
});
