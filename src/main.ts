import { PUBLISH_VIEW, PublishView } from "./ui/PublishView";
import {
	ConfirmationModal,
	Menu,
	Modal,
	Notice,
	Platform,
	Plugin,
	TFile,
	TFolder,
	debounce,
} from "obsidian";
import { AuthService } from "./auth/AuthService";
import { SecretTokens } from "./auth/SecretTokens";
import { BuildWatcher, buildPhaseLabel, failedBuildStep } from "./publish/BuildStatus";
import { DiffItem } from "./publish/DiffEngine";
import { ReviewCache } from "./publish/ReviewCache";
import { VaultScanner } from "./publish/VaultScanner";
import { GitHubApi } from "./github/GitHubApi";
import { GitHubClient } from "./github/GitHubClient";
import { OnboardingService } from "./site/OnboardingService";
import { fetchRemoteContent } from "./site/RemoteTree";
import { SiteSettingsService } from "./site/SiteSettingsService";
import {
	GlintPublishSettings,
	clearSession,
	siteKey,
	isRepoConfigured,
	normalizeSettings,
	syncExcludedFolders,
} from "./settings";
import { ignorePatternFolders } from "./site/GlintProject";
import { HashCache } from "./utils/cache";
import { base64ToBytes } from "./utils/format";
import {
	defaultBaseUrl,
	isNotePath,
	publishUrl,
	siteUrlFromBaseUrl,
	siteUrlFromRepo,
} from "./utils/paths";
import { gitBlobSha } from "./publish/BlobHash";
import { DebugLogModal } from "./ui/DebugLogModal";
import { PreviewModal } from "./ui/PreviewModal";
import { DebugLog } from "./utils/DebugLog";
import { FilterModal } from "./ui/FilterModal";
import { OnboardingModal } from "./ui/OnboardingModal";
import { PublishChangesModal } from "./ui/PublishChangesModal";
import { GlintPublishSettingTab } from "./ui/SettingsTab";
import { SitePreview } from "./ui/SitePreview";
import { StatusBarView } from "./ui/StatusBar";
import { copyText, createButton, openExternal } from "./ui/kit";

export default class GlintPublishPlugin extends Plugin {
	settings: GlintPublishSettings = normalizeSettings(null);
	auth!: AuthService;
	api!: GitHubApi;
	onboarding!: OnboardingService;
	siteSettings!: SiteSettingsService;
	buildWatcher!: BuildWatcher;

	/** Only on desktop, where Glint can run. */
	sitePreview: SitePreview | null = null;

	private tokenStore!: SecretTokens;
	private hashCache!: HashCache;
	private statusBar: StatusBarView | null = null;
	private lastBuildPhase = "waiting";
	readonly log = new DebugLog();
	private readonly refreshSiteCacheSoon = debounce(() => void this.refreshSiteCache(), 1000, true);

	get scanner(): VaultScanner {
		return new VaultScanner(this.app, this.settings.filters, this.hashCache);
	}

	get isLoggedIn(): boolean {
		return this.auth?.isLoggedIn ?? false;
	}

	get isSiteConfigured(): boolean {
		return isRepoConfigured(this.settings.repo);
	}

	async onload(): Promise<void> {
		this.log.add("plugin loaded");
		const logUnexpected = (error: unknown): void => {
			if (error instanceof Error && error.stack?.includes("plugin:glint-publish:")) this.log.error("unexpected error", error);
		};
		this.registerDomEvent(window, "error", (event) => logUnexpected(event.error));
		this.registerDomEvent(window, "unhandledrejection", (event) => logUnexpected(event.reason));
		await this.loadSettings();

		this.tokenStore = new SecretTokens(this.app);
		this.auth = new AuthService(this.tokenStore, (error) => this.log.error("session expired", error));
		this.api = new GitHubApi(new GitHubClient(
			(force) => this.auth.getAccessToken(force),
			(method, path, status) => this.log.request(method, path, status),
		));
		this.onboarding = new OnboardingService(this.api);
		this.siteSettings = new SiteSettingsService(this.api);
		this.buildWatcher = new BuildWatcher(this.api);
		this.hashCache = new HashCache(`vault:${this.app.vault.getName()}`);

		this.registerView(PUBLISH_VIEW, leaf => new PublishView(leaf, () => new PublishChangesModal(this.app, this)));
		if (Platform.isDesktop) {
			this.sitePreview = new SitePreview(this);
			// Closing Obsidian does not unload plugins.
			this.registerDomEvent(window, "beforeunload", () => this.sitePreview?.stop());
		}
		this.addSettingTab(new GlintPublishSettingTab(this.app, this));
		this.registerMenus();
		this.registerCommands();

		this.addRibbonIcon("cloud-upload", "Publish changes to Glint", () => this.openPublishChanges());

		if (Platform.isDesktopApp) {
			const statusEl = this.addStatusBarItem();
			this.statusBar = new StatusBarView(statusEl, () => this.onStatusBarActivate());
		}

		this.buildWatcher.subscribe((state) => {
			this.updateStatusBar();
			if (state.phase === this.lastBuildPhase) return;
			const previous = this.lastBuildPhase;
			this.lastBuildPhase = state.phase;
			this.log.add(`build ${state.phase}`);
			if (state.phase === "failure" && state.run) void this.logFailedStep(state.run.id);
			if (state.phase === "success" && previous !== "success") {
				new Notice("Glint Publish succeeded. GitHub Pages is deploying the new build.");
			} else if (state.phase === "failure" || state.phase === "cancelled") {
				new Notice(
					state.phase === "failure"
						? "Glint publish failed. Open the workflow run on GitHub for details."
						: "The Glint publish workflow was cancelled.",
				);
			}
		});

		this.app.workspace.onLayoutReady(() => {
			this.updateStatusBar();
			void this.refreshSiteCache();
		});

		const invalidate = (): void => this.invalidateReviewCache();
		this.registerEvent(this.app.vault.on("modify", invalidate));
		this.registerEvent(this.app.vault.on("create", invalidate));
		this.registerEvent(this.app.vault.on("delete", invalidate));
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
			invalidate();
			const home = this.settings.homepage;
			if (!home || !(home.path === oldPath || home.path.startsWith(oldPath + "/"))) return;
			const previous = home.path;
			home.path = file.path + previous.slice(oldPath.length);
			this.settings.pendingHome = [...new Set([...(this.settings.pendingHome ?? []), previous, home.path])];
			void this.saveSettings();
		}));
	}

	private async logFailedStep(runId: number): Promise<void> {
		const { owner, name } = this.settings.repo;
		try {
			this.log.add(`build failed at ${failedBuildStep(await this.api.listRunJobs(owner, name, runId))}`);
		} catch {
			// The failed request is already in the log.
		}
	}

	onunload(): void {
		this.buildWatcher?.stop();
		this.sitePreview?.stop();
	}

	async loadSettings(): Promise<void> {
		this.settings = normalizeSettings(await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.updateStatusBar();
	}

	handleRepoChanged(): void {
		this.settings.siteCache = undefined;
		void this.saveSettings();
		this.refreshSiteCacheSoon();
	}

	async followConfigIgnorePatterns(): Promise<void> {
		this.settings.filters.excludedOverridden = false;
		await this.saveSettings();
		await this.refreshSiteCache();
	}

	authStateChanged(): void {
		this.updateStatusBar();
	}

	confirmLogout(done: () => void): void {
		const modal = new ConfirmationModal(this.app)
			.setTitle("Log out of GitHub?")
			.setContent("Your site stays online and your notes stay in the vault. The chosen repository and excluded folders are cleared on this device.");
		modal.addButton((button) => button.setButtonText("Log out").setDestructive().onClick(() => {
			this.logout();
			done();
		}));
		modal.addCancelButton("Cancel");
		modal.open();
	}

	private logout(): void {
		this.sitePreview?.stop();
		this.auth.logout();
		const next = clearSession(this.settings);
		this.settings = next;
		void this.saveSettings();
		new Notice("Logged out of GitHub.");
	}

	openPublishChanges(options: { quickPath?: string } = {}): void {
		if (!this.isLoggedIn || !this.isSiteConfigured) {
			this.openOnboarding();
			return;
		}
		new PublishChangesModal(this.app, this, options).open();
	}

	reviewCache: ReviewCache | null = null;
	customizationRevision = 0;

	reviewCacheKey(): string {
		const filters = this.settings.filters;
		return JSON.stringify({
			repo: this.settings.repo,
			pendingSite: this.settings.pendingSites?.[siteKey(this.settings.repo)],
			pendingHome: this.settings.pendingHome,
			customizationRevision: this.customizationRevision,
			included: filters.included,
			excluded: filters.excluded,
		});
	}

	invalidateReviewCache(): void {
		this.reviewCache = null;
	}

	publishCurrentFile(): void {
		const file = this.app.workspace.getActiveFile();
		if (!file) {
			new Notice("Open a note first.");
			return;
		}
		if (!isNotePath(file.path)) {
			new Notice("Only markdown notes, canvases, and Bases can be published on their own.");
			return;
		}
		this.openPublishChanges({ quickPath: file.path });
	}

	openOnboarding(refreshSettings?: () => void): void {
		if (!this.isLoggedIn || !this.isSiteConfigured) new OnboardingModal(this.app, this, refreshSettings).open();
	}

	openFilterModal(): void {
		new FilterModal(this.app, this).open();
	}

	refreshPublishTabs(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(PUBLISH_VIEW)) {
			if (leaf.view instanceof PublishView) leaf.view.settingsChanged();
		}
	}

	openSettings(): void {
		const settings = (
			this.app as unknown as {
				setting?: { open(): void; openTabById(id: string): void };
			}
		).setting;
		if (settings) {
			settings.open();
			const selectPlugin = () => settings.openTabById(this.manifest.id);
			if (Platform.isMobile) {
				// Let the mobile Settings screen mount before selecting the plugin page.
				window.requestAnimationFrame(() => window.requestAnimationFrame(selectPlugin));
			} else {
				selectPlugin();
			}
			return;
		}
		new Notice("Open settings and choose Glint Publish.");
	}

	getSiteUrl(): string | null {
		const baseUrl = this.settings.siteCache?.baseUrl;
		const fromConfig = siteUrlFromBaseUrl(baseUrl);
		if (fromConfig) return fromConfig;
		const repo = this.settings.repo;
		return siteUrlFromRepo(repo.owner, repo.name);
	}

	publishUrlFor(vaultPath: string): string | null {
		const file = this.app.vault.getFileByPath(vaultPath);
		if (file && this.app.metadataCache.getFileCache(file)?.frontmatter?.permalink === "/index") {
			return this.getSiteUrl();
		}
		const repo = this.settings.repo;
		const baseUrl =
			this.settings.siteCache?.baseUrl ??
			(repo.owner && repo.name ? defaultBaseUrl(repo.owner, repo.name) : undefined);
		return publishUrl(baseUrl, vaultPath);
	}

	openLiveSite(vaultPath?: string): void {
		const url = vaultPath ? this.publishUrlFor(vaultPath) : this.getSiteUrl();
		if (!url) {
			new Notice("No site yet. Finish setup first.");
			return;
		}
		openExternal(url);
	}

	showPublishUrl(url: string | null | undefined): void {
		if (!url) {
			new Notice("No site link yet.");
			return;
		}
		const modal = new Modal(this.app);
		modal.setTitle("Site link");
		const input = modal.contentEl.createEl("input", {
			cls: "glint-input",
			attr: { type: "text", readonly: "", "aria-label": "Site link" },
		});
		input.value = url;
		modal.modalEl.addClass("glint-link-modal");
		const footer = modal.contentEl.createDiv({ cls: "glint-dialog-footer" });
		createButton(footer, "Copy", { cta: true }).onclick = () => void copyText(url, "Link copied.");
		modal.open();
		input.focus();
		input.select();
	}

	async confirmUseLiveVersion(item: DiffItem): Promise<void> {
		if (!item.remoteSha) {
			new Notice("There is no live version of this file.");
			return;
		}
		const modal = new ConfirmationModal(this.app);
		modal
			.addClass("glint-confirm-modal")
			.setTitle("Use live version?")
			.setContent(
				`This replaces ${item.path} in your vault with the version on your site. You cannot undo it here.`,
			);
		modal.addButton((button) =>
			button
				.setButtonText("Use live version")
				.setDestructive()
				.onClick(async () => {
					await this.replaceLocalWithLive(item);
				}),
		);
		modal.addCancelButton("Cancel");
		modal.open();
	}

	private async replaceLocalWithLive(item: DiffItem): Promise<void> {
		try {
			const repo = this.settings.repo;
			const blob = await this.api.getBlob(repo.owner, repo.name, item.remoteSha ?? "");
			const buffer = base64ToBytes(blob.content).buffer as ArrayBuffer;
			const existing = this.app.vault.getAbstractFileByPath(item.path);
			if (existing instanceof TFile) {
				await this.app.vault.modifyBinary(existing, buffer);
			} else {
				await this.ensureParentFolder(item.path);
				await this.app.vault.createBinary(item.path, buffer);
			}
			new Notice(`Replaced ${item.path} with the live version. Review the change before publishing.`);
		} catch (error) {
			this.log.error("live restore failed", error);
			new Notice(error instanceof Error ? error.message : String(error));
		}
	}

	private async ensureParentFolder(path: string): Promise<void> {
		const index = path.lastIndexOf("/");
		if (index < 0) return;
		const folder = path.slice(0, index);
		const existing = this.app.vault.getAbstractFileByPath(folder);
		if (existing instanceof TFolder) return;
		try {
			await this.app.vault.createFolder(folder);
		} catch (error) {
			if (!(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) throw error;
		}
	}

	private async refreshSiteCache(): Promise<void> {
		if (!this.isLoggedIn || !this.isSiteConfigured) return;
		try {
			const config = await this.siteSettings.load(this.settings.repo);
			if (!config.exists) return;
			const cache = this.settings.siteCache ?? {};
			let changed = false;
			if (cache.pageTitle !== config.pageTitle || cache.baseUrl !== config.baseUrl) {
				this.settings.siteCache = {
					pageTitle: config.pageTitle,
					baseUrl: config.baseUrl,
				};
				changed = true;
			}
			if (syncExcludedFolders(this.settings, ignorePatternFolders(config.ignorePatterns))) {
				changed = true;
			}
			if (changed) await this.saveSettings();
		} catch {
			// Keep the cached settings when refreshing them fails.
		}
	}

	updateStatusBar(): void {
		if (!this.statusBar) return;
		const build = this.buildWatcher?.current;
		if (build && (build.phase === "queued" || build.phase === "in_progress" || build.phase === "waiting")) {
			if (build.phase !== "waiting" || build.run) {
				this.statusBar.set(
					"busy",
					"loader",
					`Glint: ${buildPhaseLabel(build)}`,
					"The Glint build is running on GitHub Actions. Click to review publishing.",
				);
				return;
			}
		}
		if (build?.phase === "failure" || build?.phase === "cancelled") {
			this.statusBar.set(
				"error",
				"alert-triangle",
				"Glint: Build failed",
				"The last build failed. Click to review or open the workflow run.",
			);
			return;
		}
		if (!this.isLoggedIn) {
			this.statusBar.set(
				"muted",
				"cloud-upload",
				"Glint: Sign in",
				"Click to connect GitHub and set up your Glint site.",
			);
			return;
		}
		if (!this.isSiteConfigured) {
			this.statusBar.set(
				"muted",
				"cloud-upload",
				"Glint: Set up site",
				"Click to choose the repository that hosts your Glint site.",
			);
			return;
		}
		if (this.settings.firstPublish) {
			this.statusBar.set(
				"muted",
				"cloud-upload",
				"Glint: Choose files",
				"Your homepage goes online after your first publish. Click to choose files.",
			);
			return;
		}
		this.statusBar.set(
			"ready",
			"cloud-upload",
			"Glint",
			"Publish changes. Click to review what will be published.",
		);
	}

	private onStatusBarActivate(): void {
		if (!this.isLoggedIn || !this.isSiteConfigured) {
			this.openOnboarding();
			return;
		}
		this.openPublishChanges();
	}

	private registerMenus(): void {
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu: Menu, file) => {
				if (!(file instanceof TFile)) return;
				if (isNotePath(file.path)) {
					menu.addItem((item) =>
						item
							.setTitle("Publish this file")
							.setIcon("cloud-upload")
							.onClick(() => this.openPublishChanges({ quickPath: file.path })),
					);
				}
				if (this.isSiteConfigured) {
					menu.addItem((item) =>
						item
							.setTitle("Open site")
							.setIcon("globe")
							.onClick(() => this.openLiveSite(file.path)),
					);
					menu.addItem((item) =>
						item
							.setTitle("Show site link")
							.setIcon("copy")
							.onClick(() => this.showPublishUrl(this.publishUrlFor(file.path))),
					);
				}
			}),
		);
	}

	private registerCommands(): void {
		this.addCommand({
			id: "publish-changes",
			name: "Publish changes",
			icon: "cloud-upload",
			callback: () => this.openPublishChanges(),
		});
		this.addCommand({
			id: "show-debug-log",
			name: "Show debug log",
			icon: "file-text",
			callback: () => new DebugLogModal(this.app, this).open(),
		});
		this.addCommand({
			id: "publish-current-file",
			name: "Publish this file",
			icon: "cloud-upload",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const available = Boolean(file && isNotePath(file.path));
				if (available && !checking) this.publishCurrentFile();
				return available;
			},
		});
		this.addCommand({
			id: "open-live-site",
			name: "Open site",
			icon: "globe",
			callback: () => this.openLiveSite(),
		});
		if (this.sitePreview) {
			const preview = this.sitePreview;
			this.addCommand({
				id: "preview-site",
				name: "Preview site",
				icon: "eye",
				callback: () => void preview.open(),
			});
			this.addCommand({
				id: "stop-preview",
				name: "Stop site preview",
				icon: "square",
				checkCallback: checking => {
					if (preview.state === "off") return false;
					if (!checking) preview.stop();
					return true;
				},
			});
		}
		this.addCommand({
			id: "open-compare",
			name: "Compare this file with live version",
			icon: "git-compare",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const available = Boolean(file && this.isSiteConfigured && this.isLoggedIn);
				if (available && !checking && file) {
					void this.compareCurrentFile(file);
				}
				return available;
			},
		});
		this.addCommand({
			id: "copy-publish-url",
			name: "Show site link of this file",
			icon: "copy",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const available = Boolean(file && this.isSiteConfigured);
				if (available && !checking && file) this.showPublishUrl(this.publishUrlFor(file.path));
				return available;
			},
		});
		this.addCommand({
			id: "open-filters",
			name: "Choose folders",
			icon: "sliders-horizontal",
			callback: () => this.openFilterModal(),
		});
		this.addCommand({
			id: "run-setup",
			name: "Set up site",
			icon: "cloud-upload",
			checkCallback: checking => {
				if (this.isLoggedIn && this.isSiteConfigured) return false;
				if (!checking) this.openOnboarding();
				return true;
			},
		});
		this.addCommand({
			id: "open-settings",
			name: "Open settings",
			icon: "settings",
			callback: () => this.openSettings(),
		});
	}

	private async compareCurrentFile(file: TFile): Promise<void> {
		try {
			const repo = this.settings.repo;
			const remote = await fetchRemoteContent(
				this.api,
				repo.owner,
				repo.name,
				repo.branch,
				repo.contentFolder,
			);
			const live = remote.files.get(file.path);
			if (!live) {
				new Notice("This file is not live yet.");
				return;
			}
			const blobSha = await gitBlobSha(new Uint8Array(await this.app.vault.readBinary(file)));
			new PreviewModal(this.app, this, { ...repo }, [{
				path: file.path,
				bucket: blobSha === live.blobSha ? "unchanged" : "changed",
				kind: isNotePath(file.path) ? "note" : "attachment",
				blobSha,
				remoteSha: live.blobSha,
				resolved: "candidate",
				defaultChecked: false,
			}]).open();
		} catch (error) {
			this.log.error("preview failed", error);
			new Notice(error instanceof Error ? error.message : String(error));
		}
	}
}
