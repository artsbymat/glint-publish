export function gitBlobHeader(byteLength: number): string {
	return `blob ${byteLength}\u0000`;
}

export async function gitBlobSha(bytes: Uint8Array): Promise<string> {
	const header = new TextEncoder().encode(gitBlobHeader(bytes.byteLength));
	const data = new Uint8Array(header.byteLength + bytes.byteLength);
	data.set(header, 0);
	data.set(bytes, header.byteLength);
	const digest = await crypto.subtle.digest("SHA-1", data);
	return toHex(new Uint8Array(digest));
}

function toHex(bytes: Uint8Array): string {
	let hex = "";
	for (const byte of bytes) {
		hex += byte.toString(16).padStart(2, "0");
	}
	return hex;
}
