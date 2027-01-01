import { isMap, isSeq, parseDocument, type Document } from "yaml";

export const FONT_ROLES = {
	title: "Title",
	header: "Headings",
	body: "Body text",
	code: "Code",
} as const;

type FontRole = keyof typeof FONT_ROLES;
export type SiteFonts = Record<FontRole, string>;
const roles = Object.keys(FONT_ROLES) as FontRole[];
const typography = ["configuration", "theme", "typography"];

function fontOverrides(document: Document): (string | number)[] | undefined {
	const path = ["configuration", "fonts"];
	const fonts = document.getIn(path);
	if (isMap(fonts)) return fonts.get("enabled") === false ? undefined : path;
	if (fonts === false) return undefined;

	const plugins = document.get("plugins");
	const isFonts = (source: string): boolean => {
		const repo = source.replace(/[#@][^/@]+$/, "").replace(/\.git$/, "");
		return /(?:^|\/)(?:quartz-)?fonts$/.test(repo);
	};
	if (isMap(plugins)) {
		const entry = plugins.items.find(({ key, value }) => isFonts(String(key)) &&
			isMap(value) && value.get("enabled") !== false);
		if (entry) return ["plugins", String(entry.key), "options"];
	}
	if (isSeq(plugins)) {
		const index = plugins.items.findIndex(entry => {
			if (!isMap(entry) || entry.get("enabled") !== true) return false;
			const source = entry.get("source");
			return isFonts(String(isMap(source) ? source.get("repo") : source));
		});
		if (index >= 0) return ["plugins", index, "options"];
	}
	return undefined;
}

function fontName(value: unknown): string {
	const name = isMap(value) ? value.get("name") : value;
	return typeof name === "string" ? name.trim() : "";
}

export function usesLocalFonts(text: string): boolean {
	const document = parseDocument(text);
	const overrides = fontOverrides(document);
	const origin = overrides && document.getIn([...overrides, "fontOrigin"]);
	// Glint also uses the Google Fonts catalog for self-hosted downloads.
	return typeof origin === "string" ? origin === "local"
		: document.getIn(["configuration", "theme", "fontOrigin"]) === "local";
}

export function readSiteFonts(text: string): SiteFonts {
	const document = parseDocument(text);
	return readFonts(document, fontOverrides(document));
}

function readFonts(document: Document, overrides: (string | number)[] | undefined): SiteFonts {
	return Object.fromEntries(roles.map(role => [
		role,
		(overrides && fontName(document.getIn([...overrides, role]))) ||
			fontName(document.getIn([...typography, role])),
	])) as SiteFonts;
}

export function updateSiteFonts(text: string, fonts: SiteFonts): string {
	const document = parseDocument(text);
	const overrides = fontOverrides(document);
	const current = readFonts(document, overrides);
	let changed = false;
	for (const role of roles) {
		const name = fonts[role].trim();
		if (name === current[role]) continue;
		changed = true;
		const themePath = [...typography, role];
		const overridePath = overrides && [...overrides, role];
		if (!name) {
			if (overridePath) document.deleteIn(overridePath);
			document.deleteIn(themePath);
		} else {
			const path = overridePath && fontName(document.getIn(overridePath)) ? overridePath : themePath;
			document.setIn(isMap(document.getIn(path)) ? [...path, "name"] : path, name);
		}
	}
	return changed ? document.toString() : text;
}
