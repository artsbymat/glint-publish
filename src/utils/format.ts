const BASE64_CHUNK = 0x8000;

export function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let index = 0; index < bytes.length; index += BASE64_CHUNK) {
		const chunk = bytes.subarray(index, index + BASE64_CHUNK);
		binary += String.fromCharCode(...chunk);
	}
	return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
	const binary = atob(value.replace(/\s+/g, ""));
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

export function utf8Bytes(value: string): Uint8Array {
	return new TextEncoder().encode(value);
}

export function bytesToText(bytes: Uint8Array): string {
	return new TextDecoder().decode(bytes);
}

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function relativeTime(timestamp: number, now = Date.now()): string {
	const seconds = Math.round((timestamp - now) / 1000);
	const abs = Math.abs(seconds);
	if (abs < 60) return seconds <= 0 ? "just now" : `in ${abs}s`;
	const minutes = Math.round(abs / 60);
	if (minutes < 60) return seconds < 0 ? `${minutes}m ago` : `in ${minutes}m`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return seconds < 0 ? `${hours}h ago` : `in ${hours}h`;
	const days = Math.round(hours / 24);
	return seconds < 0 ? `${days}d ago` : `in ${days}d`;
}

export function shortSha(sha: string | undefined): string {
	return sha ? sha.slice(0, 7) : "";
}
