export interface RepoSettings {
	owner: string;
	name: string;
	branch: string;
	contentFolder: string;
}

export interface FilterSettings {
	included: string[];
	excluded: string[];
	excludedOverridden?: boolean;
}

export interface CachedUser {
	login: string;
	avatarUrl?: string;
	id?: number;
}

export interface SiteCache {
	pageTitle?: string;
	baseUrl?: string;
}

export interface PendingSite {
	configDraft?: { base: string; text: string };
	pageTitle?: string;
	baseUrl?: string;
	features?: Record<string, boolean>;
	themeName?: string;
	customTheme?: string;
	themePreset?: string;
	upgrade?: string;
}

export function siteKey(repo: RepoSettings): string {
	return JSON.stringify([repo.owner, repo.name, repo.branch]);
}

export interface GlintPublishSettings {
	schemaVersion: number;
	repo: RepoSettings;
	filters: FilterSettings;
	user?: CachedUser;
	siteCache?: SiteCache;
	pendingSites?: Record<string, PendingSite>;
	themePresets?: Record<string, string>;
	homepage?: { path: string; previous: string | null };
	pendingHome?: string[];
	/** Setup is saved, but the site stays offline until the first publish. */
	firstPublish?: boolean;
}

export const EMPTY_REPO: RepoSettings = {
	owner: "",
	name: "",
	branch: "main",
	contentFolder: "content",
};

export function normalizeSettings(raw: unknown): GlintPublishSettings {
	const data = typeof raw === "object" && raw !== null ? (raw as Partial<GlintPublishSettings>) : {};
	const repo = typeof data.repo === "object" && data.repo !== null ? data.repo : EMPTY_REPO;
	const filters: Partial<FilterSettings> =
		typeof data.filters === "object" && data.filters !== null ? data.filters : {};
	return {
		schemaVersion: 1,
		pendingSites: data.pendingSites,
		themePresets: data.themePresets,
		homepage: typeof data.homepage?.path === "string" ? {
			path: data.homepage.path,
			previous: typeof data.homepage.previous === "string" ? data.homepage.previous : null,
		} : undefined,
		pendingHome: Array.isArray(data.pendingHome) ? data.pendingHome.filter(path => typeof path === "string") : [],
		firstPublish: data.firstPublish === true,
		repo: {
			owner: typeof repo.owner === "string" ? repo.owner : "",
			name: typeof repo.name === "string" ? repo.name : "",
			branch: typeof repo.branch === "string" && repo.branch.trim() ? repo.branch : "main",
			contentFolder:
				typeof repo.contentFolder === "string" && repo.contentFolder.trim()
					? normalizeFolder(repo.contentFolder)
					: "content",
		},
		filters: {
			included: uniqueFolders(filters.included),
			excluded: uniqueFolders(filters.excluded),
			excludedOverridden: filters.excludedOverridden === true,
		},
		user: data.user && typeof data.user.login === "string" ? data.user : undefined,
		siteCache:
			data.siteCache && typeof data.siteCache === "object"
				? {
						pageTitle:
							typeof data.siteCache.pageTitle === "string"
								? data.siteCache.pageTitle
								: undefined,
						baseUrl:
							typeof data.siteCache.baseUrl === "string"
								? data.siteCache.baseUrl
								: undefined,
					}
				: undefined,
	};
}

export function normalizeFolder(folder: string): string {
	return folder.replace(/^\/+|\/+$/g, "").replace(/\\/g, "/");
}

function uniqueFolders(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const result: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string") continue;
		const folder = normalizeFolder(entry);
		if (!folder || seen.has(folder)) continue;
		seen.add(folder);
		result.push(folder);
	}
	return result;
}

export function isRepoConfigured(repo: RepoSettings): boolean {
	return Boolean(repo.owner && repo.name && repo.branch && repo.contentFolder);
}

export function clearSession(settings: GlintPublishSettings): GlintPublishSettings {
	return {
		...settings,
		user: undefined,
		repo: { ...EMPTY_REPO },
		siteCache: undefined,
		pendingHome: [],
		firstPublish: false,
		filters: { ...settings.filters, excluded: [], excludedOverridden: false },
	};
}

export function syncExcludedFolders(settings: GlintPublishSettings, folders: string[]): boolean {
	if (settings.filters.excludedOverridden) return false;
	const next = [...folders];
	const previous = settings.filters.excluded;
	if (next.length === previous.length && next.every((folder, index) => folder === previous[index])) {
		return false;
	}
	settings.filters.excluded = next;
	return true;
}
