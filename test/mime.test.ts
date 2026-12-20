import { describe, expect, it } from "vitest";
import { mimeTypeFor } from "../src/utils/mime";

describe("image mime types", () => {
	it("types the images the review can preview", () => {
		expect(mimeTypeFor("assets/logo.svg")).toBe("image/svg+xml");
		expect(mimeTypeFor("assets/photo.PNG")).toBe("image/png");
		expect(mimeTypeFor("assets/photo.jpeg")).toBe("image/jpeg");
		expect(mimeTypeFor("assets/anim.gif")).toBe("image/gif");
		expect(mimeTypeFor("assets/pic.webp")).toBe("image/webp");
	});

	it("falls back to a generic type for anything else", () => {
		expect(mimeTypeFor("notes/a.md")).toBe("application/octet-stream");
		expect(mimeTypeFor("archive.zip")).toBe("application/octet-stream");
	});
});
