import { describe, expect, it } from "vitest";
import { gitBlobHeader, gitBlobSha } from "../src/publish/BlobHash";

describe("git blob hashes", () => {
	it("matches Git's blob hash for known content", async () => {
		expect(gitBlobHeader(0)).toBe("blob 0\u0000");
		expect(await gitBlobSha(new Uint8Array())).toBe(
			"e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
		);
		expect(await gitBlobSha(new TextEncoder().encode("hello"))).toBe(
			"b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0",
		);
	});

	it("hashes bytes rather than text", async () => {
		const bytes = new Uint8Array([0, 255, 10, 13]);
		const first = await gitBlobSha(bytes);
		const second = await gitBlobSha(new Uint8Array([0, 255, 10, 13]));
		expect(first).toBe(second);
		expect(first).toMatch(/^[0-9a-f]{40}$/);
	});
});
