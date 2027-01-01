import { editFonts } from "./FontEditor";
import { editTheme } from "./ThemeEditor";
import { CustomizationEditor, renderAsset } from "./Customization";
import {
	App,
	ConfirmationModal,
	Notice,
	PluginSettingTab,
	Setting,
	SettingDefinitionItem,
} from "obsidian";
import type GlintPublishPlugin from "../main";
import { BUILD_SCRIPT_PATH, CONFIG_PATH, DEFAULT_PAGE_TITLE, GITHUB_WEB, GLINT_APP_SETTINGS_URL, WORKFLOW_PATH } from "../constants";
import { normalizeFolder, PendingSite, RepoSettings, siteKey } from "../settings";
import { SITE_FEATURES, supportsFeature } from "../site/SiteFeatures";
import { configThemeName, type LoadedConfig } from "../site/SiteSettingsService";
import { pendingConfigText, readConfigFeatures, readConfigValues, validateConfigDraft } from "../site/GlintProject";
import { normalizeBaseUrl } from "../utils/paths";
import { FilterModal } from "./FilterModal";
import { changeHome, chooseHome, homeStatus } from "./StartHere";
import { DebugLogModal } from "./DebugLogModal";
import { createButton, createIconButton, openExternal } from "./kit";

const FEATURE = "feature:";
const RECOMMENDED_SITE_TITLE_LENGTH = 16;
const titleCharacters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export class GlintPublishSettingTab extends PluginSettingTab {
	private accessStatus = "";
	private site: LoadedConfig | null = null;
	private siteError = "";
	private loadingSite = false;
	private saving = false;
	private siteWrites = Promise.resolve();

	constructor(
		app: App,
		private readonly plugin: GlintPublishPlugin,
	) {
		super(app, plugin);
	}

	hide(): void {
		super.hide();
		this.site = null;
		this.siteError = "";
		this.plugin.refreshPublishTabs();
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const ready = this.plugin.isLoggedIn && this.plugin.isSiteConfigured;
		const help: SettingDefinitionItem = {
			type: "group",
			heading: "Help",
			items: [{
				name: "Debug log",
				desc: "Send this to the developer when something goes wrong. It has no private details.",
				render: (setting) => {
					createButton(setting.controlEl, "View log").onclick = () => new DebugLogModal(this.app, this.plugin).open();
				},
			}],
		};
		if (!ready) {
			return [{
				type: "group",
				heading: "Get started",
				items: [{
					name: this.plugin.isLoggedIn ? "Finish setup" : "Connect your site",
					desc: this.plugin.isLoggedIn ? "Choose where your site is stored." : "Sign in to GitHub and create your site.",
					render: (setting) => this.renderSetup(setting),
				}],
			}, help];
		}
		return [
			{
				type: "group",
				heading: "Site",
				items: [
					{
						name: "Your site",
						desc: this.plugin.getSiteUrl()?.replace(/^https?:\/\//, "") ?? "",
						render: (setting) => {
							void this.loadSite();
							createButton(setting.controlEl, "Open site", { icon: "external-link" }).onclick = () => this.plugin.openLiveSite();
						},
					},
					...(this.plugin.sitePreview ? [{
						name: "Preview",
						desc: "See your site on this computer before you publish. It updates as you write.",
						render: (setting: Setting) => this.renderPreview(setting, this.plugin.sitePreview),
					}] : []),
					{
						name: "Site title",
						render: (setting) => this.renderSiteText(setting, "pageTitle", "Site title"),
					},
					{
						name: "Homepage",
						render: setting => {
							const status = homeStatus(this.plugin);
							setting.setDesc(status.warning || (status.root
								? "index.md. Move or rename it to choose another note."
								: status.path ?? "Not chosen yet."));
							const change = createButton(setting.controlEl, "Change");
							change.disabled = status.root || status.conflict;
							change.onclick = () => chooseHome(this.plugin, this.plugin.settings.filters.excluded,
								path => void changeHome(this.plugin, path, () => this.update()));
						},
					},
					{
						type: "page",
						name: "Site features",
						desc: "Toggle plugins and apply your changes during your next publish.",
						displayValue: () => this.site ? `${[...this.configFeatures].filter(([key, enabled]) => this.pendingSite.features?.[key] ?? enabled).length} on` : "",
						items: this.featureGroups(),
					},
				],
			},
			{
				type: "group",
				heading: "Appearance",
				items: [{
					name: "Theme",
					desc: "Choose a preset or customize light and dark colors. Save, then select glint.config.yaml in Publish changes.",
					render: (setting: Setting) => this.renderTheme(setting),
				}, {
					name: "Fonts",
					desc: "Set the font families for titles, headings, body text and code.",
					render: (setting: Setting) => this.renderFonts(setting),
				}, ...([
					["Custom CSS", "glint.css"], ["Custom JavaScript", "glint.js"], ["Site icon", "glint-icon.png"],
				] as const).map(([name, path]) => ({
					name,
					render: (setting: Setting) => void renderAsset(this.app, setting, path, () => {
						this.plugin.customizationRevision++;
						this.plugin.invalidateReviewCache();
						this.update();
						new Notice("Saved locally. Select " + path + " in Publish changes.");
					}),
				}))],
			},
			{
				type: "group",
				heading: "Folders",
				items: [
					{
						name: "Included folders",
						desc: "New notes here are selected for you. Drafts and notes with publish: false are not.",
						render: (setting) => {
							setting.settingEl.addClass("glint-settings-list-row");
							this.renderFilterList(setting, "included");
						},
					},
					{
						name: "Excluded folders",
						desc: "Files here are left out, even with publish: true.",
						render: (setting) => {
							setting.settingEl.addClass("glint-settings-list-row");
							this.renderFilterList(setting, "excluded");
						},
					},
				],
			},
			{
				type: "group",
				heading: "Account",
				items: [
					{
						name: "GitHub account",
						desc: this.plugin.settings.user?.login ? `Signed in as ${this.plugin.settings.user.login}` : "Signed in",
						render: (setting) => {
							createButton(setting.controlEl, "Log out").onclick = () => this.plugin.confirmLogout(() => {
								this.resetSite();
								this.update();
							});
						},
					},
					{
						name: "Repository access",
						desc: this.accessStatus || "Check that Glint Publish can update your site.",
						render: (setting) => this.renderAccess(setting),
					},
				],
			},
			{
				type: "group",
				items: [{
					type: "page",
					name: "Advanced",
					desc: "Site configuration, repository settings and Glint version.",
					items: [
						{
							name: CONFIG_PATH,
							desc: "Edit your site configuration and publish it with your other changes.",
							render: setting => this.renderConfigEditor(setting),
						},
						{
							name: "Repository",
							desc: `${this.plugin.settings.repo.owner}/${this.plugin.settings.repo.name}. Log out to change it.`,
							render: (setting) => {
								const { owner, name } = this.plugin.settings.repo;
								createButton(setting.controlEl, "View on GitHub", { icon: "external-link" }).onclick = () => openExternal(`${GITHUB_WEB}/${owner}/${name}`);
							},
						},
						{
							name: "Branch",
							desc: "Branch your site is built from.",
							control: {
								type: "text",
								key: "branch",
								placeholder: "main",
								validate: (value) => (value.trim() ? undefined : "Enter a branch name."),
							},
						},
						{
							name: "Notes folder",
							desc: "Folder on GitHub that holds your notes.",
							control: {
								type: "text",
								key: "contentFolder",
								placeholder: "content",
								validate: (value) => (value.trim() ? undefined : "Enter a folder name."),
							},
						},
						{
							name: "Site address",
							desc: "Change this only if you use your own domain.",
							render: (setting) => this.renderSiteText(setting, "baseUrl", "Site address"),
						},
						{
							name: "Glint version",
							desc: this.site?.version ?? "Builds your site.",
							render: (setting) => this.renderBuildVersion(setting),
						},
						...(this.plugin.sitePreview ? [{
							name: "Glint on this computer",
							desc: "Used only for the preview.",
							render: (setting: Setting) => void this.renderLocalGlint(setting, this.plugin.sitePreview),
						}] : []),
					],
				}],
			},
			help,
		];
	}

	getControlValue(key: string): unknown {
		if (key === "branch" || key === "contentFolder") return this.plugin.settings.repo[key];
		const feature = SITE_FEATURES.find(({ key: name }) => FEATURE + name === key);
		return feature ? this.pendingSite.features?.[feature.key] ?? this.configFeatures.get(feature.key) ?? false : "";
	}

	setControlValue(key: string, value: unknown): void {
		if (key.startsWith(FEATURE)) {
			const name = key.slice(FEATURE.length);
			const baseline = this.configFeatures.get(name);
			if (baseline === undefined || this.saving) return;
			const features = { ...this.pendingSite.features };
			if (value === baseline) delete features[name];
			else features[name] = value === true;
			void this.saveSite({ features: Object.keys(features).length ? features : undefined }, undefined, false);
			return;
		}
		if (key !== "branch" && key !== "contentFolder") return;
		const text = typeof value === "string" ? value.trim() : "";
		const next = key === "branch" ? text || "main" : normalizeFolder(text) || "content";
		if (next === this.plugin.settings.repo[key]) return;
		this.plugin.settings.repo[key] = next;
		this.resetSite();
		this.plugin.handleRepoChanged();
	}

	private resetSite(): void {
		this.site = null;
		this.siteError = "";
		this.accessStatus = "";
	}

	/** Reads the site configuration once each time settings open. */
	private async loadSite(): Promise<void> {
		if (this.site || this.siteError || this.loadingSite) return;
		const repo = { ...this.plugin.settings.repo };
		this.loadingSite = true;
		try {
			const site = await this.plugin.siteSettings.load(repo, true);
			if (!sameRepo(repo, this.plugin.settings.repo)) {
				// The branch or folder changed while loading. The update below reads the new one.
			} else if (site.exists) {
				this.site = site;
				this.plugin.settings.siteCache = { pageTitle: site.pageTitle, baseUrl: site.baseUrl };
				await this.plugin.saveSettings();
			} else this.siteError = `${CONFIG_PATH} is missing from the repository.`;
		} catch (error) {
			this.plugin.log.error("settings failed", error);
			this.siteError = error instanceof Error ? error.message : String(error);
		} finally {
			this.loadingSite = false;
		}
		this.update();
	}

	private get configFeatures(): ReadonlyMap<string, boolean> {
		const draft = this.pendingSite.configDraft;
		return draft ? readConfigFeatures(draft.text, this.pendingSite.upgrade ?? this.site?.version ?? null)
			: this.site?.features ?? new Map();
	}

	private featureGroups(): SettingDefinitionItem[] {
		const features = this.configFeatures;
		return (["Navigation", "Content", "Reading"] as const).map((heading): SettingDefinitionItem => ({
			type: "group",
			heading,
			items: SITE_FEATURES.filter(feature => feature.group === heading).map(feature => {
				const available = features.has(feature.key);
				const old = this.site && !supportsFeature(feature, this.pendingSite.upgrade ?? this.site.version);
				return {
					name: feature.name,
					desc: old ? `Needs Glint ${feature.since} or later. Upgrade in Advanced.`
						: this.site && !available ? `Edit ${CONFIG_PATH} to change this.` : feature.desc || undefined,
					control: { type: "toggle", key: FEATURE + feature.key, disabled: () => !available || this.saving },
				};
			}),
		}));
	}

	private renderConfigEditor(setting: Setting): void {
		const button = createButton(setting.controlEl, "Edit");
		button.onclick = async () => {
			const repo = { ...this.plugin.settings.repo };
			const key = siteKey(repo);
			button.disabled = true;
			try {
				const { config } = await this.plugin.siteSettings.loadBuild(repo);
				const pending = this.plugin.settings.pendingSites?.[key];
				const outdated = pending?.configDraft && pending.configDraft.base !== config;
				if (outdated) new Notice("The repository configuration changed. The editor is showing the current version.");
				const source = pending ? pendingConfigText(config, outdated ? { ...pending, configDraft: undefined } : pending) : config;
				new CustomizationEditor(this.app, CONFIG_PATH, source, async text => {
					if (this.plugin.settings.pendingSites?.[key] !== pending) {
						throw new Error("Local settings changed. Reopen the configuration editor.");
					}
					validateConfigDraft(text);
					if (text === source && !outdated) return true;
					const keepPalette = pending?.customTheme && pending.themeName === configThemeName(text);
					return this.saveSite({
						configDraft: text === config ? undefined : { base: config, text },
						pageTitle: undefined,
						baseUrl: undefined,
						features: undefined,
						themeName: keepPalette ? pending.themeName : undefined,
						customTheme: keepPalette ? pending.customTheme : undefined,
						themePreset: keepPalette ? pending.themePreset : undefined,
					}, repo);
				}).open();
			} catch (error) {
				new Notice(error instanceof Error ? error.message : String(error));
			} finally {
				button.disabled = false;
			}
		};
	}

	private get pendingSite(): PendingSite {
		return this.plugin.settings.pendingSites?.[siteKey(this.plugin.settings.repo)] ?? {};
	}

	private async saveSite(values: PendingSite, repo = this.plugin.settings.repo, notify = true): Promise<boolean> {
		const key = siteKey(repo);
		const pending = this.plugin.settings.pendingSites ??= {};
		const previous = pending[key];
		const next = { ...previous, ...values };
		if (Object.values(next).some(value => value !== undefined)) pending[key] = next;
		else delete pending[key];
		if (notify) this.saving = true;
		const write = this.siteWrites.then(() => this.plugin.saveSettings());
		this.siteWrites = write.catch(() => undefined);
		try {
			await write;
			this.plugin.invalidateReviewCache();
			this.plugin.refreshPublishTabs();
			if (notify) new Notice("Saved locally. Select glint.config.yaml in Publish changes.");
			return true;
		} catch (error) {
			if (pending[key] === next || pending[key] === undefined) {
				if (previous) pending[key] = previous;
				else delete pending[key];
			}
			this.plugin.log.error("settings failed", error);
			new Notice(error instanceof Error ? error.message : String(error));
			return false;
		} finally {
			if (notify) this.saving = false;
			this.update();
		}
	}

	private renderFonts(setting: Setting): void {
		const button = createButton(setting.controlEl, "Edit fonts");
		button.disabled = !this.site || this.saving;
		button.onclick = async () => {
			const repo = { ...this.plugin.settings.repo };
			const key = siteKey(repo);
			button.disabled = true;
			try {
				const { config } = await this.plugin.siteSettings.loadBuild(repo);
				const pending = this.plugin.settings.pendingSites?.[key];
				if (pending?.configDraft && pending.configDraft.base !== config) {
					throw new Error("The repository configuration changed. Reopen the configuration editor in Settings.");
				}
				const source = pending ? pendingConfigText(config, pending) : config;
				validateConfigDraft(source);
				editFonts(this.app, source, async text => {
					if (!sameRepo(repo, this.plugin.settings.repo) || this.plugin.settings.pendingSites?.[key] !== pending) {
						throw new Error("Local settings changed. Reopen the font editor.");
					}
					if (text === source) return true;
					return this.saveSite({
						configDraft: text === config ? undefined : { base: config, text },
						pageTitle: undefined,
						baseUrl: undefined,
						features: undefined,
					}, repo);
				});
			} catch (error) {
				new Notice(error instanceof Error ? error.message : String(error));
			} finally {
				button.disabled = false;
			}
		};
	}

	private renderTheme(setting: Setting): void {
		const button = createButton(setting.controlEl, "Edit theme");
		button.disabled = !this.site || this.saving;
		button.onclick = async () => {
			const repo = { ...this.plugin.settings.repo };
			try {
				const site = await this.plugin.siteSettings.loadBuild(repo);
				const name = configThemeName(pendingConfigText(site.config, this.pendingSite));
				const source = this.pendingSite.customTheme ?? await site.loadTheme(name);
				const preset = this.pendingSite.themePreset ?? this.plugin.settings.themePresets?.[siteKey(repo)];
				editTheme(this.app, name, source, preset, values => this.saveSite(values, repo));
			} catch (error) {
				new Notice(error instanceof Error ? error.message : String(error));
			}
		};
	}

	private renderPreview(setting: Setting, preview: GlintPublishPlugin["sitePreview"]): (() => void) | void {
		if (!preview) return;
		const draw = (): void => {
			const { state } = preview;
			setting.controlEl.empty();
			if (state !== "off") {
				createButton(setting.controlEl, state === "running" ? "Stop" : "Cancel").onclick = () => preview.stop();
			}
			const open = createButton(setting.controlEl, state === "starting" ? "Building…" : state === "running" ? "Open" : "Start");
			open.disabled = state === "starting";
			open.onclick = () => void preview.open();
		};
		preview.onChange = draw;
		draw();
		return () => {
			if (preview.onChange === draw) preview.onChange = null;
		};
	}

	private async renderLocalGlint(setting: Setting, preview: GlintPublishPlugin["sitePreview"]): Promise<void> {
		if (!preview) return;
		const versions = await preview.installedVersions();
		setting.controlEl.empty();
		setting.setDesc(versions.length ? `${versions.join(", ")}. Used only for the preview.` : "Not downloaded. The preview asks before it downloads Glint.");
		if (!versions.length) return;
		const remove = createButton(setting.controlEl, "Remove");
		remove.onclick = async () => {
			if (preview.state === "starting") {
				new Notice("Wait until the preview is ready, or cancel it first.");
				return;
			}
			remove.disabled = true;
			try {
				await preview.removeGlint();
				new Notice("Glint was removed from this computer. Your site and notes are unchanged.");
			} catch (error) {
				this.plugin.log.error("settings failed", error);
				new Notice("Could not remove Glint. Stop previews in other vaults, then try again.");
			}
			void this.renderLocalGlint(setting, preview);
		};
	}

	private renderSetup(setting: Setting): void {
		if (this.plugin.isLoggedIn) {
			createButton(setting.controlEl, "Log out").onclick = () => this.plugin.confirmLogout(() => this.update());
		}
		createButton(setting.controlEl, this.plugin.isLoggedIn ? "Continue setup" : "Run setup", { cta: true }).onclick =
			() => this.plugin.openOnboarding(() => this.update());
	}

	private renderAccess(setting: Setting): void {
		createButton(setting.controlEl, "Manage", { icon: "external-link" }).onclick = () => openExternal(GLINT_APP_SETTINGS_URL);
		const check = createButton(setting.controlEl, "Check");
		check.onclick = async () => {
			check.disabled = true;
			const { owner, name } = this.plugin.settings.repo;
			try {
				const repos = await this.plugin.onboarding.listAllRepos();
				this.accessStatus = repos.some(repo => repo.full_name.toLowerCase() === `${owner}/${name}`.toLowerCase())
					? "Glint Publish can update your site."
					: "Glint Publish cannot access this repository. Choose Manage and add it.";
			} catch (error) {
				this.plugin.log.error("app check failed", error);
				this.accessStatus = error instanceof Error ? error.message : String(error);
			}
			this.update();
		};
	}

	private renderBuildVersion(setting: Setting): void {
		const check = createButton(setting.controlEl, "Check for upgrade");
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
					new Notice(`Glint ${latestVersion} is the latest version.`);
					return;
				}
				const location = build.configuredVersion ? WORKFLOW_PATH : BUILD_SCRIPT_PATH;
				new Notice(currentVersion
					? `Your site uses Glint ${currentVersion}. The latest is ${latestVersion}. To upgrade, edit ${location} on GitHub.`
					: `Could not find the Glint version. Check ${WORKFLOW_PATH} on GitHub.`);
				return;
			}
			const upgradeScript = targetVersion !== build.version;
			const modal = new ConfirmationModal(this.app)
				.setTitle(upgradeScript ? `Upgrade Glint to ${targetVersion}?` : "Update build files?")
				.setContent(
					(upgradeScript ? `Your site now uses ${build.version}. ` : "") +
					(build.migrate ? "This also updates the build script and workflow on GitHub. " : "") +
					"Review and publish this upgrade in Publish changes.",
				);
			modal.addButton((button) => button.setButtonText(upgradeScript ? "Upgrade" : "Update").setCta().onClick(async () => {
				await this.saveSite({ upgrade: targetVersion }, repo);
			}));
			modal.addCancelButton("Cancel");
			modal.open();
		} catch (error) {
			this.plugin.log.error("settings failed", error);
			new Notice(error instanceof Error ? error.message : String(error));
		}
	}

	private renderSiteText(setting: Setting, key: "pageTitle" | "baseUrl", label: string): void {
		setting.settingEl.addClass("glint-settings-row");
		const draft = this.pendingSite.configDraft;
		const current = this.pendingSite[key] ?? (draft ? readConfigValues(draft.text)?.[key] : undefined) ?? this.site?.[key] ?? this.plugin.settings.siteCache?.[key] ?? "";
		const input = setting.controlEl.createEl("input", { cls: "glint-input", attr: { type: "text", "aria-label": label } });
		input.value = current;
		input.disabled = !this.site || this.saving;
		const save = createButton(setting.controlEl, "Save");
		const refresh = (): void => {
			const value = input.value.trim();
			save.disabled = input.disabled || value === current;
			if (key !== "pageTitle") return;

			const tooLong = [...titleCharacters.segment(value)].length > RECOMMENDED_SITE_TITLE_LENGTH;
			input.classList.toggle("glint-input-warning", tooLong);
			setting.setDesc(this.siteError || (tooLong
				? `Use ${RECOMMENDED_SITE_TITLE_LENGTH} characters or fewer for a title that fits more easily.`
				: "Shown at the top of your site."));
		};
		refresh();
		input.oninput = refresh;
		save.onclick = async () => {
			const value = key === "baseUrl" ? normalizeBaseUrl(input.value) : input.value.trim() || DEFAULT_PAGE_TITLE;
			if (!value) {
				new Notice("Enter a valid site address without spaces.");
				return;
			}
			await this.saveSite({ [key]: value });
		};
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
				text: followsConfig ? "From your site" : "Your own list",
			});
			if (!followsConfig) {
				const reset = createButton(info, "Use site list", { icon: "refresh-cw" });
				reset.addEventListener("click", () => {
					void this.plugin.followConfigIgnorePatterns().then(() => this.update());
				});
			}
		}
	}
}

function sameRepo(a: RepoSettings, b: RepoSettings): boolean {
	return a.owner === b.owner && a.name === b.name && a.branch === b.branch && a.contentFolder === b.contentFolder;
}
