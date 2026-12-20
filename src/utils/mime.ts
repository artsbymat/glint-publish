import { extensionOf } from "./paths";

const MIME_TYPES: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	svg: "image/svg+xml",
	avif: "image/avif",
	bmp: "image/bmp",
	pdf: "application/pdf",
};

export function mimeTypeFor(path: string): string {
	return MIME_TYPES[extensionOf(path)] ?? "application/octet-stream";
}
