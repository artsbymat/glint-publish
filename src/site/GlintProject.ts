import type { PendingSite } from "../settings";
import { readFeatures, SITE_FEATURES, writeFeatures } from "./SiteFeatures";
import { isMap, isSeq, parseDocument, stringify, type Document } from "yaml";
import { BUILD_SCRIPT_PATH, CONFIG_PATH, WORKFLOW_PATH } from "../constants";
import { isDotPath } from "../utils/paths";
import { assets } from "./Customization";

export const VERSION_PATH = ".glint-version";

function explicitPublishPath(document: Document): (string | number)[] | null {
	const plugins = document.get("plugins", true);
	if (isMap(plugins)) return ["plugins", "explicit-publish"];
	if (!isSeq(plugins)) return null;
	const index = plugins.items.findIndex((entry) => {
		if (!isMap(entry)) return false;
		const source = entry.get("source");
		return source === "explicit-publish" || source === "@quartz-community/explicit-publish";
	});
	return index === -1 ? null : ["plugins", index, "enabled"];
}

export interface GlintConfigValues {
	pageTitle: string;
	baseUrl: string;
	explicitPublish: boolean;
}

export interface LoadedConfigValues extends GlintConfigValues {
	ignorePatterns: string[];
}

function defaultConfig(values: GlintConfigValues, configDir?: string): object {
	return {
		configuration: {
			pageTitle: values.pageTitle,
			locale: "en-US",
			baseUrl: values.baseUrl,
			ignorePatterns: ["private", "templates", ...(configDir ? [configDir] : [])],
			theme: { name: "default" },
		},
		plugins: { "explicit-publish": values.explicitPublish },
	};
}

export function buildConfigYaml(values: GlintConfigValues, configDir?: string): string {
	return stringify(defaultConfig(values, configDir), { lineWidth: 0 });
}

export function readConfigValues(text: string): LoadedConfigValues | null {
	try {
		const document = parseDocument(text);
		if (document.errors.length > 0) return null;
		const pageTitle = document.getIn(["configuration", "pageTitle"]);
		const baseUrl = document.getIn(["configuration", "baseUrl"]);
		const explicitPath = explicitPublishPath(document);
		const explicit = explicitPath ? document.getIn(explicitPath, true) : undefined;
		const explicitEnabled = isMap(explicit)
			? explicit.get("enabled") !== false
			: explicitPath?.length === 3 && explicit === undefined
				? true
				: document.getIn(explicitPath ?? []) === true;
		const ignore = document.getIn(["configuration", "ignorePatterns"]);
		const patterns =
			ignore && typeof ignore === "object" && "toJSON" in ignore
				? (ignore as { toJSON(): unknown }).toJSON()
				: ignore;
		return {
			pageTitle: typeof pageTitle === "string" ? pageTitle : "",
			baseUrl: typeof baseUrl === "string" ? baseUrl : "",
			explicitPublish: explicitEnabled,
			ignorePatterns: Array.isArray(patterns)
				? patterns.filter((entry): entry is string => typeof entry === "string")
				: [],
		};
	} catch {
		return null;
	}
}

/** The live configuration, without the files the plugin keeps out of the site. */
export function buildPreviewConfig(text: string, excludedFolders: readonly string[]): string {
	const values = readConfigValues(text);
	if (!values) throw new Error(`${CONFIG_PATH} is not valid YAML. Fix it in the repository, then try again.`);
	const document = parseDocument(text);
	document.setIn(["configuration", "ignorePatterns"], [
		...values.ignorePatterns,
		...[...excludedFolders, ...assets.keys()].map(path => path.replace(/[\\*?[\]{}!]/g, "\\$&")),
	]);
	return document.toString();
}

export function readConfigFeatures(text: string, version: string | null): Map<string, boolean> {
	return readFeatures(parseDocument(text), version);
}

export function ignorePatternFolders(patterns: readonly string[]): string[] {
	const folders = new Set<string>();
	for (const raw of patterns) {
		if (typeof raw !== "string" || raw.startsWith("!")) continue;
		const pattern = raw.trim().replace(/^\.\//, "").replace(/\/+$/, "");
		if (!pattern || isDotPath(pattern) || /[*?[\]{}]/.test(pattern)) continue;
		folders.add(pattern);
	}
	return [...folders].sort((a, b) => a.localeCompare(b));
}

export function updateConfigText(
	text: string,
	values: Partial<Pick<GlintConfigValues, "pageTitle" | "baseUrl">> & { themeName?: string; disableExplicitPublish?: boolean; features?: ReadonlyMap<string, boolean> },
): string {
	const document = parseDocument(text);
	if (document.errors.length > 0) throw new Error("glint.config.yaml is not valid YAML.");
	if (values.pageTitle !== undefined) document.setIn(["configuration", "pageTitle"], values.pageTitle);
	if (values.baseUrl !== undefined) document.setIn(["configuration", "baseUrl"], values.baseUrl);
	if (values.themeName !== undefined) document.setIn(["configuration", "theme", "name"], values.themeName);
	if (values.features) writeFeatures(document, values.features);
	if (values.disableExplicitPublish) {
		const path = explicitPublishPath(document) ?? (document.has("plugins") ? null : ["plugins", "explicit-publish"]);
		if (path) {
			const current = document.getIn(path, true);
			document.setIn(isMap(current) ? [...path, "enabled"] : path, false);
		}
	}
	return document.toString();
}

export function buildSiteScript(version?: string): string {
	return `#!/usr/bin/env bash
set -euo pipefail

${version ? `version="\${GLINT_VERSION:-${version}}"` : 'version="$(<.glint-version)"\n[[ "$version" =~ ^v[0-9]+[.][0-9]+[.][0-9]+$ ]]'}
releases="https://github.com/artsbymat/glint/releases"
archive="glint-\${version}-x86_64-unknown-linux-musl.tar.gz"
release="$releases/download/$version"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

(
  cd "$work"
  curl -fsSLO "$release/$archive"
  curl -fsSLO "$release/SHA256SUMS"
  sha256sum --check --ignore-missing SHA256SUMS
  tar -xzf "$archive" glint
)

"$work/glint" build "$@"
`;
}

export function buildDeployWorkflow(branch: string, contentFolder: string, incremental = true, version?: string): string {
	const cacheDir = ".glint-cache";
	const cachePrefix = `glint-${version ?? "${{ hashFiles('.glint-version') }}"}-\${{ runner.os }}-\${{ runner.arch }}-\${{ github.ref_name }}-`;
	const restore = incremental ? `
          fetch-depth: 0
      - name: Restore Glint snapshot
        id: glint-cache
        if: github.event_name == 'push'
        uses: actions/cache/restore@v6
        with:
          path: ${cacheDir}
          key: ${cachePrefix}\${{ github.run_id }}-\${{ github.run_attempt }}
          restore-keys: ${cachePrefix}` : "";
	const cacheArgument = incremental ? ` --cache-dir ${cacheDir}` : "";
	const save = incremental ? `
      - name: Save Glint snapshot
        if: github.event_name == 'push' && hashFiles('${cacheDir}/current.json') != ''
        uses: actions/cache/save@v6
        with:
          path: ${cacheDir}
          key: \${{ steps.glint-cache.outputs.cache-primary-key }}` : "";
	return `name: Publish Glint
on:
  push:
    branches: [${JSON.stringify(branch)}]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: github-pages
  cancel-in-progress: false

jobs:
  pages:
    runs-on: ubuntu-24.04
    environment:
      name: github-pages
      url: \${{ steps.deploy.outputs.page_url }}
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false${restore}
      - uses: actions/configure-pages@v6
        id: pages
      - run: bash scripts/build-site.sh -d ${shellQuote(contentFolder)}${cacheArgument}
        env:
          GLINT_BASE_URL: \${{ steps.pages.outputs.base_url }}${save}
      - uses: actions/upload-pages-artifact@v5
        with:
          path: public
      - uses: actions/deploy-pages@v5
        id: deploy
`;
}

export function buildGitignore(): string {
	return `public/
.glint-cache/
.glint-preview-*/
.glint/
`;
}

export interface SetupFile {
	path: string;
	content: string;
}

export function setupFiles(
	values: GlintConfigValues,
	branch: string,
	contentFolder: string,
	configDir?: string,
): SetupFile[] {
	return [
		{ path: CONFIG_PATH, content: buildConfigYaml(values, configDir) },
		{ path: BUILD_SCRIPT_PATH, content: buildSiteScript() },
		{ path: WORKFLOW_PATH, content: buildDeployWorkflow(branch, contentFolder) },
		{ path: ".gitignore", content: buildGitignore() },
	];
}

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Converts legacy plugin names and list entries to the current mapping. */
export function migrateConfig(text: string): string {
	const document = parseDocument(text);
	if (document.errors.length) throw new Error("glint.config.yaml is not valid YAML.");
	const plugins = document.get("plugins", true);
	if (!isMap(plugins) && !isSeq(plugins)) return text;
	const list = isSeq(plugins);
	const entries = list ? plugins.items.flatMap(node => {
		if (!isMap(node)) return [];
		const { source, ...fields } = node.toJSON() as Record<string, unknown>;
		return typeof source === "string" ? [[source, { enabled: false, order: 50, ...fields }] as const] : [];
	}) : Object.entries(plugins.toJSON() as Record<string, unknown>);
	const next = new Map<string, unknown>();
	for (const [source, value] of entries) {
		const key = source.replace(/^@quartz-community\//, "");
		if (key === "crawl-links" || key === "content-index") {
			const configurationKey = key === "crawl-links" ? "links" : "contentIndex";
			if (typeof value === "object" && value && "options" in value &&
				!document.hasIn(["configuration", configurationKey])) {
				document.setIn(["configuration", configurationKey], value.options);
			}
			continue;
		}
		next.set(key, value);
	}
	if (list) {
		for (const feature of SITE_FEATURES) {
			if (feature.on && !feature.since && !next.has(feature.key)) next.set(feature.key, false);
		}
	}
	if (!list && entries.length === next.size && entries.every(([key]) => next.has(key))) return text;
	document.set("plugins", document.createNode(Object.fromEntries(next)));
	return document.toString();
}

export function assertCurrentConfigDraft(remote: string, pending?: PendingSite): void {
	if (pending?.configDraft && pending.configDraft.base !== remote) {
		throw new Error("The repository configuration changed. Reopen the configuration editor in Settings.");
	}
}

export function pendingConfigText(remote: string, pending: PendingSite): string {
	let text = pending.configDraft?.text ?? remote;
	if (pending.upgrade && pending.upgrade.localeCompare("v0.1.16", "en", { numeric: true }) >= 0) {
		text = migrateConfig(text);
	}
	const features = new Map(Object.entries(pending.features ?? {}));
	return pending.pageTitle !== undefined || pending.baseUrl !== undefined || pending.themeName !== undefined || features.size
		? updateConfigText(text, { ...pending, features }) : text;
}

export function validateConfigDraft(text: string): void {
	const document = parseDocument(text);
	if (document.errors.length || !isMap(document.contents)) {
		throw new Error(document.errors[0]?.message ?? "Enter a YAML configuration mapping.");
	}
}
