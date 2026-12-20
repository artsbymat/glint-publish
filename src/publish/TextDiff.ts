import { diffLines } from "diff";

export type DiffRowKind = "added" | "removed" | "context";

export interface DiffRow {
	kind: DiffRowKind;
	oldLine: number | null;
	newLine: number | null;
	text: string;
}

export interface TextDiff {
	rows: DiffRow[];
	added: number;
	removed: number;
	truncated: boolean;
}

export function buildTextDiff(oldText: string, newText: string, maxRows = 400): TextDiff {
	const result: TextDiff = { rows: [], added: 0, removed: 0, truncated: false };
	if (oldText === newText) return result;
	let oldLine = 1;
	let newLine = 1;
	for (const part of diffLines(oldText, newText)) {
		const lines = part.value.split("\n");
		if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
		for (const line of lines) {
			if (result.rows.length >= maxRows) {
				result.truncated = true;
				return result;
			}
			if (part.added) {
				result.rows.push({ kind: "added", oldLine: null, newLine, text: line });
				result.added += 1;
				newLine += 1;
			} else if (part.removed) {
				result.rows.push({ kind: "removed", oldLine, newLine: null, text: line });
				result.removed += 1;
				oldLine += 1;
			} else {
				result.rows.push({ kind: "context", oldLine, newLine, text: line });
				oldLine += 1;
				newLine += 1;
			}
		}
	}
	return result;
}

export function looksBinary(bytes: Uint8Array): boolean {
	const limit = Math.min(bytes.length, 8000);
	for (let index = 0; index < limit; index += 1) {
		if (bytes[index] === 0) return true;
	}
	return false;
}
