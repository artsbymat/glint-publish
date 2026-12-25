import type { App } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { VaultScanner } from "../src/publish/VaultScanner";
import type { HashCache } from "../src/utils/cache";

describe("vault scan", () => {
	it("stores every new hash in batches and reuses known ones", async () => {
		const files = Array.from({ length: 450 }, (_, index) => ({ path: `note-${index}.md`, stat: { mtime: index, size: 1 } }));
		const readBinary = vi.fn().mockResolvedValue(new Uint8Array([65]).buffer);
		const app = {
			vault: { configDir: "config", getFiles: () => files, readBinary, adapter: { exists: () => Promise.resolve(false) } },
			metadataCache: { resolvedLinks: {}, getFileCache: () => null },
		} as unknown as App;
		const stored: { path: string; mtime: number }[][] = [];
		const cache = {
			getMany: (lookups: unknown[]) => Promise.resolve(lookups.map((_, index) => (index === 0 ? "known" : null))),
			setMany: (entries: { path: string; mtime: number }[]) => {
				stored.push(entries);
				return Promise.resolve();
			},
		} as unknown as HashCache;

		const progress: number[] = [];
		const { files: scanned } = await new VaultScanner(app, { included: [], excluded: [] }, cache)
			.scan(new Set(), ({ done }) => progress.push(done));

		expect(scanned).toHaveLength(450);
		expect(scanned[0]?.blobSha).toBe("known");
		expect(readBinary).toHaveBeenCalledTimes(449);
		expect(stored.map(batch => batch.length)).toEqual([200, 200, 49]);
		expect(stored.flat().map(entry => entry.path)).toEqual(files.slice(1).map(file => file.path));
		expect(stored.flat().at(-1)?.mtime).toBe(449);
		expect(progress.at(-1)).toBe(450);
	});
});
