import { Document, isMap, isSeq } from "yaml";

export interface SiteFeature {
	key: string;
	name: string;
	desc: string;
	group: "Navigation" | "Content" | "Reading";
	/** State Glint uses when the config does not mention the feature. */
	on: boolean;
	/** First Glint release that accepts the key. Older builds fail on unknown plugins. */
	since?: string;
}

/** Built-in switches and their defaults when omitted from the site configuration. */
export const SITE_FEATURES: readonly SiteFeature[] = [
	{ key: "search", name: "Search", desc: "Find pages by title and text.", group: "Navigation", on: true },
	{ key: "explorer", name: "Explorer", desc: "Folder list in the sidebar.", group: "Navigation", on: true },
	{ key: "graph", name: "Graph", desc: "Map of links between notes.", group: "Navigation", on: true },
	{ key: "backlinks", name: "Backlinks", desc: "Notes that link to the current page.", group: "Navigation", on: true },
	{ key: "table-of-contents", name: "Table of contents", desc: "Headings of the current page.", group: "Navigation", on: true },
	{ key: "breadcrumbs", name: "Breadcrumbs", desc: "Folder path above the title.", group: "Navigation", on: true },
	{ key: "recent-notes", name: "Recent notes", desc: "List of recently updated notes.", group: "Navigation", on: false },
	{ key: "obsidian-plugin-excalidraw", name: "Excalidraw", desc: "Show drawings with zoom and links.", group: "Content", on: false, since: "v0.1.11" },
	{ key: "canvas-page", name: "Canvas", desc: "Show canvas files as pages.", group: "Content", on: true },
	{ key: "bases-page", name: "Bases", desc: "Show Bases as tables, cards and boards.", group: "Content", on: true },
	{ key: "latex", name: "Math", desc: "Show LaTeX formulas.", group: "Content", on: true },
	{ key: "note-properties", name: "Note properties", desc: "Show properties on each page.", group: "Content", on: true },
	{ key: "tag-list", name: "Tag list", desc: "Show tags below the title.", group: "Content", on: false },
	{ key: "darkmode", name: "Dark mode", desc: "Button to switch light and dark.", group: "Reading", on: true },
	{ key: "reader-mode", name: "Reader mode", desc: "Button to hide the sidebars.", group: "Reading", on: true },
	{ key: "alias-redirects", name: "Alias redirects", desc: "", group: "Content", on: true },
	{ key: "article-title", name: "Article title", desc: "", group: "Reading", on: true },
	{ key: "cname", name: "CNAME", desc: "", group: "Content", on: true },
	{ key: "comments", name: "Comments", desc: "", group: "Reading", on: false },
	{ key: "content-meta", name: "Content meta", desc: "", group: "Reading", on: true },
	{ key: "content-page", name: "Content page", desc: "", group: "Content", on: true },
	{ key: "created-modified-date", name: "Created modified date", desc: "", group: "Content", on: true },
	{ key: "description", name: "Description", desc: "", group: "Content", on: true },
	{ key: "encrypted-pages", name: "Encrypted pages", desc: "", group: "Content", on: true },
	{ key: "explicit-publish", name: "Explicit publish", desc: "", group: "Content", on: false },
	{ key: "favicon", name: "Favicon", desc: "", group: "Content", on: true },
	{ key: "folder-page", name: "Folder page", desc: "", group: "Content", on: true },
	{ key: "fonts", name: "Fonts", desc: "", group: "Reading", on: false },
	{ key: "footer", name: "Footer", desc: "", group: "Content", on: true },
	{ key: "github-flavored-markdown", name: "GitHub Flavored Markdown", desc: "", group: "Content", on: true },
	{ key: "hard-line-breaks", name: "Hard line breaks", desc: "", group: "Content", on: false },
	{ key: "obsidian-flavored-markdown", name: "Obsidian Flavored Markdown", desc: "", group: "Content", on: true },
	{ key: "og-image", name: "Social preview image", desc: "", group: "Content", on: true },
	{ key: "page-title", name: "Page title", desc: "", group: "Content", on: true },
	{ key: "reading-order", name: "Reading order", desc: "", group: "Content", on: false },
	{ key: "remove-draft", name: "Remove draft", desc: "", group: "Content", on: false },
	{ key: "short-permalinks", name: "Short permalinks", desc: "", group: "Content", on: true },
	{ key: "slides", name: "Slides", desc: "", group: "Reading", on: true, since: "v0.1.16" },
	{ key: "spacer", name: "Spacer", desc: "", group: "Content", on: true },
	{ key: "syntax-highlighting", name: "Syntax highlighting", desc: "", group: "Reading", on: true },
	{ key: "tag-page", name: "Tag page", desc: "", group: "Content", on: true },
	{ key: "unlisted-pages", name: "Unlisted pages", desc: "", group: "Content", on: true },
];

const PREFIX = "@quartz-community/";

function pluginPath(document: Document, key: string): (string | number)[] | null {
	const plugins = document.get("plugins", true);
	if (isMap(plugins)) return ["plugins", plugins.has(PREFIX + key) ? PREFIX + key : key];
	if (!isSeq(plugins)) return plugins == null ? ["plugins", key] : null;
	const index = plugins.items.findIndex(entry => isMap(entry) && [key, PREFIX + key].includes(String(entry.get("source"))));
	return index < 0 ? null : ["plugins", index];
}

/** Reads each feature. A feature is missing from the result when this config cannot switch it. */
export function readFeatures(document: Document, version: string | null): Map<string, boolean> {
	const states = new Map<string, boolean>();
	for (const feature of SITE_FEATURES) {
		const path = pluginPath(document, feature.key);
		if (!path || !supportsFeature(feature, version)) continue;
		const value = document.getIn(path);
		// The older list format turns a plugin on only when it says so.
		const listed = typeof path[1] === "number";
		states.set(feature.key, isMap(value) ? (listed ? value.get("enabled") === true : value.get("enabled") !== false)
			: typeof value === "boolean" ? value : feature.on);
	}
	return states;
}

export function supportsFeature(feature: SiteFeature, version: string | null): boolean {
	return !feature.since || (version !== null && version.localeCompare(feature.since, "en", { numeric: true }) >= 0);
}

/** Changes only the enabled state, so layout, options and comments stay as written. */
export function writeFeatures(document: Document, changes: ReadonlyMap<string, boolean>): void {
	for (const [key, enabled] of changes) {
		const path = pluginPath(document, key);
		if (!path) throw new Error("This site's configuration does not list the feature. Edit glint.config.yaml in the repository.");
		document.setIn(isMap(document.getIn(path)) ? [...path, "enabled"] : path, enabled);
	}
}
