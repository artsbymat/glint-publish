import { renderAsset } from "./Customization";
import {
	App,
	ConfirmationModal,
	Notice,
	PluginSettingTab,
	Setting,
	SettingDefinitionItem,
} from "obsidian";
import type GlintPublishPlugin from "../main";
import { BUILD_SCRIPT_PATH, DEFAULT_PAGE_TITLE, GLINT_APP_SETTINGS_URL, WORKFLOW_PATH } from "../constants";
import { normalizeFolder } from "../settings";
import { normalizeBaseUrl } from "../utils/paths";
import { FilterModal } from "./FilterModal";
import { changeHome, chooseHome, homeStatus } from "./StartHere";
import { createButton, createIconButton, externalLink } from "./kit";

export class GlintPublishSettingTab extends PluginSettingTab {
	private installStatus = "";

	constructor(
		app: App,
		private readonly plugin: GlintPublishPlugin,
	) {
		super(app, plugin);
	}

	hide(): void {
		super.hide();
		this.plugin.refreshPublishTabs();
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				type: "group",
				heading: "Account",
				items: [
					{
						name: "GitHub account",
						desc: "The Glint Publish app signs in with GitHub device flow. Tokens stay in Obsidian SecretStorage.",
						render: (setting) => this.renderAccount(setting),
					},
					{
						name: "GitHub app access",
						desc: "Check whether the Glint Publish app can access the site repository.",
						render: (setting) => this.renderInstallStatus(setting),
					},
					{
						name: "Authorization",
						desc: "Review or revoke the app on GitHub.",
						render: (setting) => {
							externalLink(setting.controlEl, "Manage GitHub app installations ↗", GLINT_APP_SETTINGS_URL);
						},
					},
				],
			},
			{
				type: "group",
				heading: "Site",
				items: [
					{
						name: "Repository",
						desc: "Log out and run setup to change the repository.",
						control: {
							type: "text",
							key: "repository",
							disabled: true,
							placeholder: "owner/repository",
							validate: (value) => validateRepository(value),
						},
					},
					{
						name: "Branch",
						desc: "Branch that holds the site and triggers the deploy workflow.",
						control: {
							type: "text",
							key: "branch",
							placeholder: "main",
							validate: (value) => (value.trim() ? undefined : "Enter a branch name."),
						},
					},
					{
						name: "Content folder",
						desc: "Folder in the repository that holds notes and attachments.",
						control: {
							type: "text",
							key: "contentFolder",
							placeholder: "content",
							validate: (value) => (value.trim() ? undefined : "Enter a folder name."),
						},
					},
					{
						name: "Start here",
						render: setting => {
							const status = homeStatus(this.plugin);
							setting.setDesc(status.warning || (status.root
								? "Move or rename index.md to choose a different homepage."
								: status.path ?? ""));
							const change = createButton(setting.controlEl, "Change");
							change.disabled = status.root || status.conflict || !this.plugin.isSiteConfigured;
							change.onclick = () => chooseHome(this.plugin, this.plugin.settings.filters.excluded,
								path => void changeHome(this.plugin, path, () => this.update()));
						},
					},
					{
						name: "Glint build version",
						desc: "Check the repository’s build script and GitHub Actions workflow.",
						render: (setting) => this.renderBuildVersion(setting),
					},
					{
						name: "Glint configuration",
						desc: "Page title and base URL are loaded from glint.config.yaml and committed back when saved.",
						render: (setting) => this.renderSiteConfig(setting),
					},
				],
			},
			{
				type: "group",
				heading: "Site customization",
				items: ([
					["Custom CSS", "glint.css"], ["Custom JavaScript", "glint.js"], ["Site icon", "glint-icon.png"],
				] as const).map(([name, path]) => ({
					name,
					render: (setting: Setting) => void renderAsset(this.app, setting, path, () => {
						this.plugin.customizationRevision++;
						this.plugin.invalidateReviewCache();
						this.update();
						new Notice("Saved locally. Select " + path + " in Publish changes.");
					}),
				})),
			},
			{
				type: "group",
				heading: "Publish filters",
				items: [
					{
						name: "Included folders",
						desc: "New notes in these folders are selected by default.",
						render: (setting) => {
							setting.settingEl.addClass("glint-settings-list-row");
							this.renderFilterList(setting, "included");
						},
					},
					{
						name: "Excluded folders",
						desc: "Files in these folders are excluded from upload. Glint’s ignorePatterns control what the build renders. Plain paths are copied here while following config.",
						render: (setting) => {
							setting.settingEl.addClass("glint-settings-list-row");
							this.renderFilterList(setting, "excluded");
						},
					},
					{
						name: "Selection precedence",
						desc: "Drafts, publish: false, and excluded folders take priority. Then publish: true and included folders select files by default.",
						render: (setting) => {
							const button = createButton(setting.controlEl, "Open folder picker", { icon: "folder" });
							button.addEventListener("click", () => {
								new FilterModal(this.app, this.plugin, () => this.update()).openModal();
							});
						},
					},
				],
			},
		];
	}

	getControlValue(key: string): unknown {
		switch (key) {
			case "repository":
				return this.plugin.settings.repo.owner && this.plugin.settings.repo.name
					? `${this.plugin.settings.repo.owner}/${this.plugin.settings.repo.name}`
					: "";
			case "branch":
				return this.plugin.settings.repo.branch;
			case "contentFolder":
				return this.plugin.settings.repo.contentFolder;
			default:
				return "";
		}
	}

	setControlValue(key: string, value: unknown): void {
		const text = typeof value === "string" ? value.trim() : "";
		let changed = false;
		switch (key) {
			case "repository": {
				const owner = text.split("/")[0] ?? "";
				const name = text.split("/")[1] ?? "";
				changed =
					owner !== this.plugin.settings.repo.owner ||
					name !== this.plugin.settings.repo.name;
				this.plugin.settings.repo.owner = owner;
				this.plugin.settings.repo.name = name;
				break;
			}
			case "branch":
				changed = (text || "main") !== this.plugin.settings.repo.branch;
				this.plugin.settings.repo.branch = text || "main";
				break;
			case "contentFolder":
				changed =
					(normalizeFolder(text) || "content") !== this.plugin.settings.repo.contentFolder;
				this.plugin.settings.repo.contentFolder = normalizeFolder(text) || "content";
				break;
			default:
				return;
		}
		if (changed) this.plugin.handleRepoChanged();
		else void this.plugin.saveSettings();
		this.plugin.updateStatusBar();
	}

	private renderAccount(setting: Setting): void {
		setting.settingEl.addClass("glint-settings-row");
		const wrap = setting.controlEl.createDiv({ cls: "glint-settings-account" });
		if (!this.plugin.isLoggedIn) {
			wrap.createSpan({ cls: "glint-muted", text: "Not signed in." });
			const login = createButton(wrap, "Run setup", { cta: true, icon: "github" });
			login.addEventListener("click", () => this.plugin.openOnboarding(() => this.update()));
			return;
		}
		const user = this.plugin.settings.user;
		wrap.createSpan({
			cls: "glint-settings-user",
			text: user?.login ? `Signed in as ${user.login}` : "Signed in",
		});
		const logout = createButton(wrap, "Log out");
		logout.addEventListener("click", () => {
			this.plugin.logout();
			this.update();
		});
		if (this.plugin.isSiteConfigured) return;
		const setup = createButton(wrap, "Continue setup", { icon: "settings" });
		setup.addEventListener("click", () => this.plugin.openOnboarding(() => this.update()));
	}

	private renderInstallStatus(setting: Setting): void {
		setting.settingEl.addClass("glint-settings-row");
		const wrap = setting.controlEl.createDiv({ cls: "glint-settings-account" });
		wrap.createSpan({
			cls: "glint-muted",
			text: this.installStatus || "Not checked yet.",
		});
		const check = createButton(wrap, "Check access", { icon: "refresh-cw" });
		check.disabled = !this.plugin.isLoggedIn;
		check.addEventListener("click", () => {
			void (async () => {
				try {
					const result = await this.plugin.onboarding.checkInstallation();
					this.installStatus = result.installation
						? `Installed on ${result.installation.account?.login ?? "your account"}`
						: "Not installed yet. Run setup to install the app.";
				} catch (error) {
					this.plugin.log.error("app check failed", error);
					this.installStatus = error instanceof Error ? error.message : String(error);
				}
				this.update();
			})();
		});
	}

	private renderBuildVersion(setting: Setting): void {
		const check = createButton(setting.controlEl, "Check for upgrade");
		check.disabled = !this.plugin.isSiteConfigured || !this.plugin.isLoggedIn;
		check.addEventListener("click", () => {
			check.disabled = true;
			void this.reviewBuildVersion().finally(() => {
				check.disabled = false;
			});
		});
	}

	private async reviewBuildVersion(): Promise<void> {
		const repo = { ...this.plugin.settings.repo };
		try {
			const build = await this.plugin.siteSettings.inspectBuildVersion(repo);
			const { currentVersion, latestVersion, targetVersion } = build;
			if (!targetVersion) {
				if (currentVersion === latestVersion) {
					new Notice(`The build already uses Glint ${latestVersion}.`);
					return;
				}
				const location = build.configuredVersion ? WORKFLOW_PATH : BUILD_SCRIPT_PATH;
				new Notice(currentVersion
					? `Detected ${currentVersion} in ${location}. Latest release is ${latestVersion}. Review the build in the repository to make version changes.`
					: `Check ${WORKFLOW_PATH} for the Glint install command.`);
				return;
			}
			const upgradeScript = targetVersion !== build.version;
			const modal = new ConfirmationModal(this.app)
				.setTitle(upgradeScript ? `Upgrade Glint to ${targetVersion}` : "Migrate Glint version pin")
				.setContent(
					`${repo.owner}/${repo.name} · ${repo.branch}\n` +
					(upgradeScript ? `.glint-version: ${build.version} → ${targetVersion}.\n` : "") +
					(build.migrate ? "Update the standard build script and workflow to use .glint-version." : "Update .glint-version only."),
				);
			modal.addButton((button) => button.setButtonText("Commit upgrade").setCta().onClick(async () => {
				try {
					const sha = await this.plugin.siteSettings.upgradeBuildVersion(repo, build.remote.baseCommitSha, targetVersion);
					this.plugin.invalidateReviewCache();
					this.plugin.buildWatcher.watch(repo.owner, repo.name, sha, WORKFLOW_PATH);
					new Notice(`Glint upgrade committed (${sha.slice(0, 7)}).`);
				} catch (error) {
					this.plugin.log.error("settings failed", error);
					new Notice(error instanceof Error ? error.message : String(error));
				}
			}));
			modal.addCancelButton("Cancel");
			modal.open();
		} catch (error) {
			this.plugin.log.error("settings failed", error);
			new Notice(error instanceof Error ? error.message : String(error));
		}
	}

	private renderSiteConfig(setting: Setting): void {
		setting.settingEl.addClass("glint-settings-row");
		const wrap = setting.controlEl.createDiv({ cls: "glint-site-config" });
		const cached = this.plugin.settings.siteCache ?? {};
		const title = wrap.createEl("input", {
			cls: "glint-input",
			attr: { type: "text", placeholder: "Page title", "aria-label": "Page title" },
		});
		title.value = cached.pageTitle ?? "";
		const base = wrap.createEl("input", {
			cls: "glint-input",
			attr: { type: "text", placeholder: "owner.github.io/site", "aria-label": "Base URL" },
		});
		base.value = cached.baseUrl ?? "";
		const actions = wrap.createDiv({ cls: "glint-settings-actions" });
		const save = createButton(actions, "Save site settings", { cta: true });
		save.addEventListener("click", () => {
			void this.saveSiteConfig(title.value, base.value);
		});
		const reload = createButton(actions, "Reload from repository", { icon: "refresh-cw" });
		reload.addEventListener("click", () => {
			void this.reloadSiteConfig();
		});
	}

	private async saveSiteConfig(pageTitle: string, baseUrl: string): Promise<void> {
		if (!this.plugin.isSiteConfigured || !this.plugin.isLoggedIn) {
			new Notice("Finish setup before saving site settings.");
			return;
		}
		const normalized = normalizeBaseUrl(baseUrl);
		if (!normalized) {
			new Notice("Enter a valid base URL for your site.");
			return;
		}
		try {
			await this.plugin.siteSettings.save(this.plugin.settings.repo, {
				pageTitle: pageTitle.trim() || DEFAULT_PAGE_TITLE,
				baseUrl: normalized,
			});
			this.plugin.settings.siteCache = {
				pageTitle: pageTitle.trim() || DEFAULT_PAGE_TITLE,
				baseUrl: normalized,
			};
			await this.plugin.saveSettings();
			new Notice("Site settings committed.");
			this.update();
		} catch (error) {
			this.plugin.log.error("settings failed", error);
			new Notice(error instanceof Error ? error.message : String(error));
		}
	}

	private async reloadSiteConfig(): Promise<void> {
		if (!this.plugin.isSiteConfigured || !this.plugin.isLoggedIn) {
			new Notice("Finish setup before loading site settings.");
			return;
		}
		try {
			const config = await this.plugin.siteSettings.load(this.plugin.settings.repo);
			if (!config.exists) {
				new Notice("No glint.config.yaml found in this repository.");
				return;
			}
			this.plugin.settings.siteCache = {
				pageTitle: config.pageTitle,
				baseUrl: config.baseUrl,
			};
			await this.plugin.saveSettings();
			this.update();
		} catch (error) {
			this.plugin.log.error("settings failed", error);
			new Notice(error instanceof Error ? error.message : String(error));
		}
	}

	private renderFilterList(setting: Setting, which: "included" | "excluded"): void {
		const wrap = setting.controlEl.createDiv({ cls: "glint-filter-summary" });
		const folders = this.plugin.settings.filters[which];
		if (folders.length === 0) {
			wrap.createSpan({ cls: "glint-muted", text: "None" });
		}
		for (const folder of folders) {
			const chip = wrap.createSpan({ cls: "glint-filter-chip" });
			chip.createSpan({ text: folder });
			const remove = createIconButton(chip, "x", `Remove ${folder}`);
			remove.addEventListener("click", () => {
				this.plugin.settings.filters[which] = folders.filter((value) => value !== folder);
				if (which === "excluded") this.plugin.settings.filters.excludedOverridden = true;
				void this.plugin.saveSettings();
				this.update();
			});
		}
		const add = createButton(wrap, "Add folder", { icon: "plus" });
		add.addEventListener("click", () => {
			new FilterModal(this.app, this.plugin, () => this.update(), which).openModal();
		});
		if (which === "excluded") {
			const info = wrap.createDiv({ cls: "glint-settings-actions" });
			wrap.prepend(info);
			const followsConfig = this.plugin.settings.filters.excludedOverridden !== true;
			info.createSpan({
				cls: "glint-muted",
				text: followsConfig ? "Following glint.config.yaml" : "Edited here",
			});
			if (!followsConfig) {
				const reset = createButton(info, "Follow config", { icon: "refresh-cw" });
				reset.addEventListener("click", () => {
					void this.plugin.followConfigIgnorePatterns().then(() => this.update());
				});
			}
		}
	}
}

function validateRepository(value: string): string | undefined {
	const trimmed = value.trim();
	if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/.test(trimmed)) {
		return "Enter owner/repository, for example artsbymat/my-notes.";
	}
	return undefined;
}
