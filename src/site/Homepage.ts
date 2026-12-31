import { isMap, isScalar, parseDocument } from "yaml";

export const HOME = "/index";
export const ROOT = "index.md";

// Use YAML offsets only. Serializing the document would reformat unrelated fields.
export function inspectNote(text: string) {
	const bom = text.startsWith("\uFEFF") ? 1 : 0;
	const newline = text.includes("\r\n") ? "\r\n" : "\n";
	const opening = /^---[ \t]*\r?\n/.exec(text.slice(bom));
	const start = bom + (opening?.[0].length ?? 0);
	const closing = opening && /^---[ \t]*\r?$/m.exec(text.slice(start));
	if (opening && !closing) throw new Error("Missing closing frontmatter delimiter.");
	const yaml = closing ? text.slice(start, start + closing.index) : "";
	const doc = parseDocument(yaml);
	if (doc.errors.length || (doc.contents && !isMap(doc.contents))) {
		throw new Error("Fix invalid YAML frontmatter before choosing this note.");
	}
	const node = doc.get("permalink", true);
	const permalink = isScalar(node) ? node.value : undefined;
	const fields = { publish: doc.get("publish"), draft: doc.get("draft") };
	function change(value: string | null) {
		if (node !== undefined) {
			if (!isScalar(node) || !node.range || typeof permalink !== "string") {
				throw new Error("Use a plain text permalink before choosing this note.");
			}
			const from = start + node.range[0];
			const to = start + node.range[1];
			const line = text.lastIndexOf("\n", from - 1) + 1;
			if (!/^\s*["']?permalink["']?\s*:\s*$/.test(text.slice(line, from)) || text.slice(from, to).includes("\n")) {
				throw new Error("Use a single-line permalink before choosing this note.");
			}
			if (value === null) {
				const end = text.indexOf("\n", to) + 1;
				const comment = text.slice(to, end);
				return text.slice(0, line) + (comment.trim() ? comment : "") + text.slice(end);
			}
			return text.slice(0, from) + (value === HOME ? HOME : JSON.stringify(value)) + text.slice(to);
		}
		if (value === null) return text;
		if (isMap(doc.contents) && doc.contents.flow) throw new Error("Use block YAML for homepage properties.");
		const entry = "permalink: " + value + newline;
		const insert = opening ? entry : "---" + newline + entry + "---" + newline;
		return text.slice(0, start) + insert + text.slice(start);
	}
	function markForPublish(): string {
		if (fields.publish === true) return text;
		if (closing && !doc.has("publish") && !(isMap(doc.contents) && doc.contents.flow)) {
			const offset = start + closing.index;
			return text.slice(0, offset) + "publish: true" + newline + text.slice(offset);
		}
		doc.set("publish", true);
		const updated = doc.toString().replace(/\n/g, newline);
		return closing ? text.slice(0, start) + updated + text.slice(start + closing.index)
			: text.slice(0, bom) + "---" + newline + updated + "---" + newline + text.slice(bom);
	}
	return { permalink, fields, change, markForPublish };
}
