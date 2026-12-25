import { chooseHome, confirmHome, homeStatus, initialHome } from "./StartHere";
import { App, Modal, setIcon } from "obsidian";
import type GlintPublishPlugin from "../main";
import { DEFAULT_PAGE_TITLE, GLINT_APP_INSTALL_URL } from "../constants";
import { DeviceCodeResponse, DeviceFlowError, pollForAccessToken, startDeviceFlow } from "../auth/DeviceFlowAuth";
import { GitHubInstallation, GitHubRepo, GitHubUser } from "../github/GitHubApi";
import { LoadedConfig } from "../site/SiteSettingsService";
import { ignorePatternFolders } from "../site/GlintProject";
import { SetupResult } from "../site/OnboardingService";
import { normalizeFolder, syncExcludedFolders } from "../settings";
import { defaultBaseUrl, normalizeBaseUrl, sanitizeRepoName } from "../utils/paths";
import { createButton, externalLink, openExternal } from "./kit";

type Step = 0 | 1 | 2 | 3 | 4;

interface SetupRow {
	label: string;
	state: "pending" | "done" | "active";
	detail?: string;
}

const STEP_LABELS = ["Account", "Install app", "Destination", "Site details", "Setup"];

export class OnboardingModal extends Modal {
	private step: Step = 0;
	private user: GitHubUser | null = null;
	private installation: GitHubInstallation | null = null;
	private installationChecked = false;
	private installationError = "";
	private checkingInstallation = false;
	private focusHandler: (() => void) | null = null;

	private device: DeviceCodeResponse | null = null;
	private authState: "idle" | "polling" | "error" = "idle";
	private authError = "";
	private pollAbort: AbortController | null = null;

	private mode: "create" | "existing" = "create";
	private repos: GitHubRepo[] = [];
	private reposLoading = false;
	private selectedRepo: GitHubRepo | null = null;
	private createdRepo: GitHubRepo | null = null;
	private repoName = "";
	private subpathRepoName = "";
	private siteType: "root" | "subpath" = "root";
	private siteTypeInitialized = false;
	private isPrivate = false;
	private branch = "main";
	private contentFolder = "content";
	private pageTitle = "";
	private baseUrl = "";

	private config: LoadedConfig | null = null;
	private configCheckedFor = "";
	private chosenHome = "";
	private get excluded(): string[] {
		return this.config?.exists ? ignorePatternFolders(this.config.ignorePatterns) : ["private", "templates", ...this.plugin.settings.filters.excluded];
	}

	private disableExplicitPublish = false;

	private busy = false;
	private error = "";
	private setupResult: SetupResult | null = null;
	private setupRows: SetupRow[] = [];
	private closed = false;

	constructor(
		app: App,
		private readonly plugin: GlintPublishPlugin,
		private readonly refreshSettings?: () => void,
	) {
		super(app);
		this.repoName = sanitizeRepoName(app.vault.getName());
		this.subpathRepoName = this.repoName;
		this.pageTitle = DEFAULT_PAGE_TITLE;
	}

	onOpen(): void {
		this.modalEl.addClass("glint-onboarding-modal");
		this.titleEl.setText("Set up Glint Publish");
		this.render();
		this.focusHandler = () => {
			if (this.step === 1 && !this.installation && !this.checkingInstallation && !this.closed) {
				void this.checkInstallation(3);
			}
		};
		window.addEventListener("focus", this.focusHandler);
		if (this.plugin.isLoggedIn) {
			void this.loadUser();
			void this.checkInstallation(3);
		}
	}

	onClose(): void {
		this.closed = true;
		this.pollAbort?.abort();
		if (this.focusHandler) window.removeEventListener("focus", this.focusHandler);
		this.focusHandler = null;
		this.contentEl.empty();
		this.refreshSettings?.();
	}

	private async loadUser(): Promise<void> {
		try {
			this.user = await this.plugin.api.getUser();
			this.plugin.settings.user = {
				login: this.user.login,
				avatarUrl: this.user.avatar_url,
				id: this.user.id,
			};
			await this.plugin.saveSettings();
			this.render();
		} catch (error) {
			this.plugin.log.error("account check failed", error);
			this.authError = error instanceof Error ? error.message : String(error);
			this.render();
		}
	}

	private render(): void {
		if (this.closed) return;
		const el = this.contentEl;
		el.empty();
		this.renderSteps(el);
		if (this.error) {
			const error = el.createDiv({ cls: "glint-callout is-error" });
			setIcon(error.createSpan({ cls: "glint-callout-icon" }), "alert-triangle");
			error.createSpan({ text: this.error });
		}
		switch (this.step) {
			case 0:
				this.renderAccount(el);
				break;
			case 1:
				this.renderInstall(el);
				break;
			case 2:
				this.renderDestination(el);
				break;
			case 3:
				this.renderDetails(el);
				break;
			case 4:
				this.renderSetup(el);
				break;
		}
		this.renderFooter(el);
	}

	private renderSteps(el: HTMLElement): void {
		const steps = el.createDiv({ cls: "glint-wizard-steps" });
		STEP_LABELS.forEach((label, index) => {
			const chip = steps.createDiv({ cls: "glint-wizard-step" });
			chip.toggleClass("is-done", index < this.step);
			chip.toggleClass("is-active", index === this.step);
			const dot = chip.createSpan({ cls: "glint-wizard-dot" });
			if (index < this.step) setIcon(dot, "check");
			else dot.setText(String(index + 1));
			chip.createSpan({ text: label });
		});
	}

	private renderAccount(el: HTMLElement): void {
		const card = el.createDiv({ cls: "glint-onboarding-card" });
		const heading = card.createDiv({ cls: "glint-onboarding-heading" });
		const icon = heading.createSpan({ cls: "glint-onboarding-icon" });
		setIcon(icon, "github");
		const title = heading.createDiv();
		title.createEl("h3", { text: "Connect GitHub" });
		title.createEl("p", {
			cls: "glint-muted",
			text: "Sign in with the Glint Publish GitHub app. Tokens are stored in Obsidian SecretStorage.",
		});

		if (this.plugin.isLoggedIn) {
			const user = card.createDiv({ cls: "glint-device-user" });
			const avatar = user.createDiv({ cls: "glint-avatar" });
			avatar.setText((this.user?.login ?? this.plugin.settings.user?.login ?? "?").slice(0, 1).toUpperCase());
			const details = user.createDiv();
			details.createDiv({
				cls: "glint-device-username",
				text: this.user?.login ?? this.plugin.settings.user?.login ?? "Signed in",
			});
			details.createDiv({ cls: "glint-muted", text: "Signed in to GitHub" });
			createButton(user, "Log out").addEventListener("click", () => {
				this.plugin.confirmLogout(() => {
					this.user = null;
					this.render();
				});
			});
			return;
		}

		if (!this.device) {
			const button = createButton(card, "Sign in with GitHub", { cta: true, icon: "github" });
			button.addEventListener("click", () => void this.startLogin());
			return;
		}

		const code = card.createDiv({ cls: "glint-device-code" });
		code.createSpan({ cls: "glint-muted", text: "Enter this code on GitHub:" });
		code.createDiv({ cls: "glint-device-code-value", text: this.device.userCode });
		const actions = code.createDiv({ cls: "glint-device-actions" });
		createButton(actions, "Open GitHub", { cta: true, icon: "external-link" }).addEventListener("click", () => {
			openExternal(this.device?.verificationUri ?? "https://github.com/login/device");
		});
		externalLink(code, "github.com/login/device ↗", "https://github.com/login/device");

		if (this.authState === "polling") {
			card.createEl("p", {
				cls: "glint-muted",
				text: "Waiting for authorization… you can close this window and sign in later.",
			});
		}
		this.authError =
			this.authError ||
			(this.authState === "error" ? "GitHub sign-in failed. Start again." : "");
		if (this.authError) {
			const error = card.createDiv({ cls: "glint-callout is-error" });
			setIcon(error.createSpan({ cls: "glint-callout-icon" }), "alert-triangle");
			error.createSpan({ text: this.authError });
			createButton(card, "Start again").addEventListener("click", () => {
				void this.startLogin();
			});
		}
	}

	private async startLogin(): Promise<void> {
		this.error = "";
		this.authError = "";
		this.authState = "polling";
		this.plugin.log.add("sign-in started");
		this.pollAbort?.abort();
		this.pollAbort = new AbortController();
		try {
			this.device = await startDeviceFlow();
			this.render();
			const tokens = await pollForAccessToken(
				this.device.deviceCode,
				this.device.interval,
				this.device.expiresIn,
				this.pollAbort.signal,
			);
			this.plugin.auth.saveTokens(tokens);
			this.plugin.log.add("sign-in completed");
			this.plugin.authStateChanged();
			await this.loadUser();
			this.device = null;
			this.authState = "idle";
			this.render();
		} catch (error) {
			if (error instanceof DeviceFlowError && error.code === "aborted") return;
			this.plugin.log.error("sign-in failed", error);
			this.authState = "error";
			this.authError = error instanceof Error ? error.message : String(error);
			this.render();
		}
	}

	private renderInstall(el: HTMLElement): void {
		const card = el.createDiv({ cls: "glint-onboarding-card" });
		card.createEl("h3", { text: "Install the GitHub app" });
		card.createEl("p", {
			cls: "glint-muted",
			text: "Glint Publish needs access to the repository that will hold your site. Install the app on your account or organization.",
		});
		const status = card.createDiv({ cls: "glint-install-status" });
		if (this.checkingInstallation || (!this.installationChecked && !this.installation)) {
			const icon = status.createSpan({ cls: "glint-install-icon is-checking" });
			setIcon(icon, "loader");
			status.createDiv().setText("Checking the app installation…");
		} else if (this.installation) {
			const icon = status.createSpan({ cls: "glint-install-icon is-success" });
			setIcon(icon, "check");
			const text = status.createDiv();
			text.createDiv({
				cls: "glint-device-username",
				text: this.installation.account?.login ?? "GitHub account",
			});
			text.createDiv({ cls: "glint-muted", text: "Glint Publish is installed" });
		} else {
			const icon = status.createSpan({ cls: "glint-install-icon is-warning" });
			setIcon(icon, "alert-triangle");
			status.createDiv().setText("Glint Publish is not installed yet.");
		}
		const actions = card.createDiv({ cls: "glint-device-actions" });
		createButton(actions, "Install Glint Publish", { cta: true, icon: "external-link" }).addEventListener(
			"click",
			() => {
				openExternal(GLINT_APP_INSTALL_URL);
				void this.checkInstallation(4);
			},
		);
		const check = createButton(actions, this.checkingInstallation ? "Checking…" : "Check again", {
			icon: "refresh-cw",
		});
		check.disabled = this.checkingInstallation;
		check.addEventListener("click", () => {
			void this.checkInstallation();
		});
		if (this.installationError) card.createEl("p", { cls: "glint-error", text: this.installationError });
	}

	private async checkInstallation(attempts = 3): Promise<void> {
		if (this.checkingInstallation) return;
		this.checkingInstallation = true;
		this.installationError = "";
		this.render();
		try {
			for (let attempt = 0; attempt < attempts; attempt += 1) {
				if (this.closed) return;
				const result = await this.plugin.onboarding.checkInstallation();
				this.installation = result.installation;
				if (result.installation) break;
				if (attempt < attempts - 1) await delay(1200);
			}
		} catch (error) {
			this.plugin.log.error("app check failed", error);
			this.installationError = error instanceof Error ? error.message : String(error);
		} finally {
			this.checkingInstallation = false;
			this.installationChecked = true;
			this.render();
		}
	}

	private renderDestination(el: HTMLElement): void {
		const card = el.createDiv({ cls: "glint-onboarding-card" });
		card.createEl("h3", { text: "Choose a destination" });
		card.createEl("p", {
			cls: "glint-muted",
			text: "Create a repository for this site or use an existing repository the app can access.",
		});
		const tabs = card.createDiv({ cls: "glint-tabs glint-destination-actions" });
		for (const mode of ["create", "existing"] as const) {
			const button = createButton(tabs, mode === "create" ? "Create new repository" : "Use existing repository",
				{ cls: "glint-tab", cta: this.mode === mode });
			button.addEventListener("click", () => {
				this.mode = mode;
				this.config = null;
				this.configCheckedFor = "";
				this.disableExplicitPublish = false;
				this.error = "";
				this.render();
				if (mode === "existing") void this.loadRepos();
			});
		}
		if (this.mode === "create") this.renderCreate(card);
		else this.renderExisting(card);
	}

	private renderCreate(card: HTMLElement): void {
		const owner = this.ownerLogin;
		const rootRepo = this.rootRepoName();
		if (!this.siteTypeInitialized && rootRepo) {
			this.siteType = "root";
			this.siteTypeInitialized = true;
		}
		if (!rootRepo) this.siteType = "subpath";
		if (this.siteType === "root" && rootRepo) this.repoName = rootRepo;

		const typeField = card.createDiv({ cls: "glint-field glint-radio-field" });
		typeField.createEl("label", { text: "Site type" });
		const types = typeField.createDiv({
			cls: "glint-radio-group",
			attr: { role: "radiogroup", "aria-label": "Site type" },
		});
		const options: Array<{ value: "root" | "subpath"; label: string; hint: string }> = [
			{
				value: "root",
				label: "Root site",
				hint: `${rootRepo || "username.github.io"} · serves the whole domain`,
			},
			{
				value: "subpath",
				label: "Subpath site",
				hint: `${owner || "username"}.github.io/${this.repoName || "repository"}`,
			},
		];
		for (const option of options) {
			const row = types.createEl("label", { cls: "glint-radio" });
			const input = row.createEl("input", {
				attr: { type: "radio", name: "glint-site-type", "aria-label": option.label },
			});
			input.checked = this.siteType === option.value;
			input.disabled = option.value === "root" && !rootRepo;
			input.addEventListener("change", () => {
				if (!input.checked) return;
				this.siteType = option.value;
				this.siteTypeInitialized = true;
				this.repoName = option.value === "root" ? rootRepo : this.subpathRepoName;
				this.error = "";
				this.render();
			});
			const text = row.createDiv({ cls: "glint-radio-text" });
			text.createSpan({ cls: "glint-radio-label", text: option.label });
			text.createSpan({ cls: "glint-radio-hint", text: option.hint });
		}

		const row = card.createDiv({ cls: "glint-field-row" });
		const repoField = row.createDiv({ cls: "glint-field" });
		repoField.createEl("label", { text: "Repository name" });
		const repoInput = repoField.createEl("input", {
			cls: "glint-input",
			attr: { "aria-label": "Repository name" },
		});
		repoInput.value = this.repoName;
		repoInput.disabled = this.siteType === "root";
		repoInput.addEventListener("input", () => {
			this.repoName = repoInput.value;
			if (this.siteType === "subpath") this.subpathRepoName = repoInput.value;
			this.updateBaseUrlPreview(card);
		});
		const visibility = row.createDiv({ cls: "glint-field" });
		visibility.createEl("label", { text: "Visibility" });
		const select = visibility.createEl("select", {
			cls: "glint-input",
			attr: { "aria-label": "Repository visibility" },
		});
		select.createEl("option", { text: "Public", value: "public" });
		select.createEl("option", { text: "Private", value: "private" });
		select.value = this.isPrivate ? "private" : "public";
		select.addEventListener("change", () => {
			this.isPrivate = select.value === "private";
		});
		card.createEl("p", {
			cls: "glint-muted",
			text: `Repository owner: ${owner || "you"}. Public is required for GitHub Pages on free plans.`,
		});
		if (this.siteType === "subpath" && rootRepo && !this.repoName.trim()) {
			card.createEl("p", {
				cls: "glint-error",
				text: "Enter a repository name. Name it " + rootRepo + " to use the root site.",
			});
		} else if (
			this.siteType === "subpath" &&
			rootRepo &&
			this.repoName.toLowerCase().endsWith(".github.io")
		) {
			card.createEl("p", {
				cls: "glint-error",
				text: `Only ${rootRepo} can serve the root site. This repository is published under a subpath.`,
			});
		}
		const preview = card.createDiv({ cls: "glint-callout" });
		setIcon(preview.createSpan({ cls: "glint-callout-icon" }), "globe");
		preview.createSpan({ text: `Site address: ${this.previewBaseUrl()}` });
	}

	private get ownerLogin(): string {
		return this.user?.login ?? this.plugin.settings.user?.login ?? "";
	}

	private rootRepoName(): string {
		const owner = this.ownerLogin.toLowerCase();
		return owner ? `${owner}.github.io` : "";
	}

	private renderExisting(card: HTMLElement): void {
		if (this.reposLoading) {
			card.createEl("p", { cls: "glint-muted", text: "Loading repositories…" });
			return;
		}
		if (this.repos.length === 0) {
			card.createEl("p", {
				cls: "glint-muted",
				text: "No repositories are available. Install the app on a repository, then check again.",
			});
			createButton(card, "Refresh repositories", { icon: "refresh-cw" }).addEventListener("click", () => {
				void this.loadRepos();
			});
			return;
		}
		const field = card.createDiv({ cls: "glint-field" });
		field.createEl("label", { text: "Repository" });
		const select = field.createEl("select", {
			cls: "glint-input",
			attr: { "aria-label": "Repository" },
		});
		for (const repo of this.repos) {
			select.createEl("option", {
				text: repo.full_name,
				value: repo.full_name,
			});
		}
		const current = this.selectedRepo?.full_name ?? this.repos[0]?.full_name;
		if (current) select.value = current;
		select.addEventListener("change", () => {
			const repo = this.repos.find((candidate) => candidate.full_name === select.value) ?? null;
			this.selectRepo(repo);
			this.render();
		});
		if (!this.selectedRepo) this.selectRepo(this.repos[0] ?? null);
		createButton(card, "Refresh list", { icon: "refresh-cw" }).addEventListener("click", () => {
			void this.loadRepos();
		});
	}

	private selectRepo(repo: GitHubRepo | null): void {
		this.selectedRepo = repo;
		if (!repo) return;
		this.branch = repo.default_branch || "main";
		this.baseUrl = defaultBaseUrl(repo.owner.login, repo.name);
		this.pageTitle = this.pageTitle || repo.name;
		this.config = null;
		this.disableExplicitPublish = false;
		this.configCheckedFor = "";
	}

	private async loadRepos(): Promise<void> {
		if (!this.installation) {
			await this.checkInstallation();
			if (!this.installation) return;
		}
		this.reposLoading = true;
		this.render();
		try {
			this.repos = await this.plugin.onboarding.listAllRepos();
			if (!this.selectedRepo && this.repos[0]) this.selectRepo(this.repos[0]);
		} catch (error) {
			this.plugin.log.error("repository list failed", error);
			this.error = error instanceof Error ? error.message : String(error);
		} finally {
			this.reposLoading = false;
			this.render();
		}
	}

	private renderDetails(el: HTMLElement): void {
		const card = el.createDiv({ cls: "glint-onboarding-card" });
		card.createEl("h3", { text: "Site details" });
		card.createEl("p", {
			cls: "glint-muted",
			text: "Page title and base URL live in the Glint configuration file. Branch and content folder stay local to this vault.",
		});
		if (this.mode === "existing" && this.selectedRepo) {
			void this.loadConfig(this.selectedRepo);
		}
		const fields = card.createDiv({ cls: "glint-field-grid" });
		const titleField = fields.createDiv({ cls: "glint-field" });
		titleField.createEl("label", { text: "Page title" });
		const title = titleField.createEl("input", {
			cls: "glint-input",
			attr: { "aria-label": "Page title" },
		});
		title.value = this.pageTitle;
		title.addEventListener("input", () => {
			this.pageTitle = title.value;
		});
		const baseField = fields.createDiv({ cls: "glint-field" });
		baseField.createEl("label", { text: "Base URL" });
		const base = baseField.createEl("input", {
			cls: "glint-input",
			attr: { "aria-label": "Base URL" },
		});
		base.value = this.baseUrl;
		base.addEventListener("input", () => {
			this.baseUrl = base.value;
		});
		const branchField = fields.createDiv({ cls: "glint-field" });
		branchField.createEl("label", { text: "Branch" });
		const branch = branchField.createEl("input", {
			cls: "glint-input",
			attr: { "aria-label": "Branch" },
		});
		branch.value = this.branch;
		branch.addEventListener("input", () => {
			this.branch = branch.value;
			this.configCheckedFor = "";
		});
		const folderField = fields.createDiv({ cls: "glint-field" });
		folderField.createEl("label", { text: "Content folder" });
		const folder = folderField.createEl("input", {
			cls: "glint-input",
			attr: { "aria-label": "Content folder" },
		});
		folder.value = this.contentFolder;
		folder.addEventListener("input", () => {
			this.contentFolder = normalizeFolder(folder.value);
		});

		if (this.config?.exists) {
			const info = card.createDiv({ cls: "glint-callout" });
			setIcon(info.createSpan({ cls: "glint-callout-icon" }), "info");
			info.createSpan({
				text: `Existing glint.config.yaml found. Its page title and base URL stay unchanged${this.config.explicitPublish ? ", but explicit-publish is on." : "."}`,
			});
			if (this.config.explicitPublish) {
				const warning = card.createDiv({ cls: "glint-callout is-warning" });
				setIcon(warning.createSpan({ cls: "glint-callout-icon" }), "alert-triangle");
				const content = warning.createDiv();
				content.createSpan({
					text: "When explicit publish is on, Glint hides notes unless frontmatter has publish: true. Turn it off to publish selected notes.",
				});
				const label = content.createEl("label", { cls: "glint-checkbox-label" });
				const checkbox = label.createEl("input", { attr: { type: "checkbox" } });
				checkbox.checked = this.disableExplicitPublish;
				checkbox.addEventListener("change", () => {
					this.disableExplicitPublish = checkbox.checked;
				});
				label.createSpan({ text: "Turn off explicit-publish in the setup commit" });
			}
		} else if (this.mode === "existing" && this.configCheckedFor) {
			const info = card.createDiv({ cls: "glint-callout is-warning" });
			setIcon(info.createSpan({ cls: "glint-callout-icon" }), "alert-triangle");
			info.createSpan({ text: "No glint.config.yaml yet. Setup will add one." });
		}

		const status = homeStatus(this.plugin);
		if (status.conflict) card.createDiv({ cls: "glint-callout is-warning", text: status.warning });
		else if (!status.root) {
			const field = card.createDiv({ cls: "glint-start-here" });
			field.createEl("strong", { text: "Start here" });
			field.createSpan({ text: status.path || this.chosenHome || "Select the homepage for your site." });
			if (!status.path) createButton(field, "Choose note", { icon: "search" }).onclick = () =>
				chooseHome(this.plugin, this.excluded, path => { this.chosenHome = path; this.render(); });
		}
		const note = card.createDiv({ cls: "glint-callout" });
		setIcon(note.createSpan({ cls: "glint-callout-icon" }), "shield");
		note.createSpan({
			text: "Setup publishes your homepage and its linked attachments. Only the selected homepage’s permalink may change.",
		});
	}

	private async loadConfig(repo: GitHubRepo): Promise<void> {
		const key = `${repo.full_name}/${this.branch}`;
		if (this.configCheckedFor === key) return;
		this.configCheckedFor = key;
		try {
			const tempRepo = {
				owner: repo.owner.login,
				name: repo.name,
				branch: this.branch,
				contentFolder: this.contentFolder,
			};
			const config = await this.plugin.siteSettings.load(tempRepo);
			if (key !== this.configCheckedFor) return;
			this.config = config;
			if (this.config.exists) {
				this.pageTitle = this.config.pageTitle || this.pageTitle;
				this.baseUrl = this.config.baseUrl || this.baseUrl;
			}
			this.render();
		} catch (error) {
			this.plugin.log.error("settings failed", error);
			this.config = null;
			this.error = error instanceof Error ? error.message : String(error);
			this.render();
		}
	}

	private previewBaseUrl(): string {
		const owner = this.ownerLogin || "owner";
		return this.repoName ? defaultBaseUrl(owner, this.repoName) : `${owner}.github.io/repository`;
	}

	private updateBaseUrlPreview(card: HTMLElement): void {
		const callout = card.querySelector(".glint-callout span:last-child");
		if (callout) callout.setText(`Site address: ${this.previewBaseUrl()}`);
	}

	private renderSetup(el: HTMLElement): void {
		const card = el.createDiv({ cls: "glint-onboarding-card" });
		card.createEl("h3", { text: this.setupResult ? "Finishing setup" : "Set up your repository" });
		card.createEl("p", {
			cls: "glint-muted",
			text: "One setup commit prepares the Glint configuration file, the build script, and the deploy workflow. Existing unrelated files are untouched.",
		});
		if (this.busy || this.setupRows.length > 0) {
			const list = card.createDiv({ cls: "glint-setup-list" });
			for (const row of this.setupRows) {
				const line = list.createDiv({ cls: "glint-setup-row" });
				const icon = line.createSpan({ cls: `glint-setup-icon is-${row.state}` });
				setIcon(icon, row.state === "done" ? "check" : row.state === "active" ? "loader" : "circle");
				line.createSpan({ text: row.label });
				line.createSpan({
					cls: `glint-setup-state is-${row.state}`,
					text:
						row.detail ??
						(row.state === "done" ? "Done" : row.state === "active" ? "Enabling…" : "Waiting"),
				});
			}
		}
		if (this.setupResult) {
			const notice = card.createDiv({ cls: "glint-callout is-success" });
			setIcon(notice.createSpan({ cls: "glint-callout-icon" }), "check");
			notice.createSpan({
				text: this.setupResult.pagesEnabled
					? "Setup complete. GitHub Pages is enabled with GitHub Actions."
					: "Setup complete. GitHub Pages needs to be enabled manually.",
			});
			for (const warning of this.setupResult.warnings) {
				const callout = card.createDiv({ cls: "glint-callout is-warning" });
				setIcon(callout.createSpan({ cls: "glint-callout-icon" }), "alert-triangle");
				callout.createSpan({ text: warning });
			}
			if (this.setupResult.commitSha) {
				const commit = card.createDiv({ cls: "glint-setup-commit" });
				commit.createSpan({ cls: "glint-muted", text: "Setup commit" });
				commit.createEl("code", { text: this.setupResult.commitSha.slice(0, 7) });
			}
		}
	}

	private async runSetup(): Promise<void> {
		if (this.busy || this.setupResult || (this.plugin.isLoggedIn && this.plugin.isSiteConfigured)) return;
		let repo = this.mode === "create" ? this.createdRepo : this.selectedRepo;
		if (!this.contentFolder || this.contentFolder === "." || this.contentFolder.includes("..")) {
			this.error = "Enter a content folder inside the repository, such as content.";
			this.render();
			return;
		}
		this.plugin.log.add("setup started", { newRepository: this.mode === "create" });
		const path = homeStatus(this.plugin).path || this.chosenHome;
		let homepage: Awaited<ReturnType<typeof initialHome>>;
		this.busy = true;
		try {
			homepage = await initialHome(this.plugin, path, this.excluded, this.contentFolder);
			if (this.closed) return;
		} catch (error) {
			this.plugin.log.error("setup failed", error);
			this.busy = false;
			this.error = error instanceof Error ? error.message : String(error);
			this.step = 3;
			this.render();
			return;
		}
		const owner = this.user?.login ?? this.plugin.settings.user?.login ?? "";
		if (this.mode === "create" && !this.createdRepo) {
			try {
				this.busy = true;
				this.error = "";
				this.setupRows = [{ label: "Creating the repository", state: "active" }];
				this.render();
				repo = await this.plugin.onboarding.createRepository(this.repoName, this.isPrivate);
				this.createdRepo = repo;
				this.branch = repo.default_branch || "main";
			} catch (error) {
				this.plugin.log.error("setup failed", error);
				this.error = error instanceof Error ? error.message : String(error);
				this.busy = false;
				this.render();
				return;
			}
		}
		if (!repo) {
			this.error = "Choose a repository first.";
			this.busy = false;
			this.render();
			return;
		}
		this.busy = true;
		this.error = "";
		const baseRows: SetupRow[] = [
			...(this.mode === "create" ? [{ label: "Created repository", state: "done" as const }] : []),
			{ label: "Configuring GitHub Pages for GitHub Actions", state: "active" },
			{ label: "Committing Glint project files", state: "pending" },
		];
		this.setupRows = baseRows;
		this.render();
		try {
			const result = await this.plugin.onboarding.setup({
				homepage,
				confirmReplacement: message => confirmHome(this.app, message),
				repo: repo,
				branch: this.branch,
				contentFolder: this.contentFolder,
				pageTitle: this.pageTitle,
				baseUrl: this.baseUrl,
				disableExplicitPublish: this.disableExplicitPublish,
				configDir: this.app.vault.configDir,
			});
			this.setupResult = result;
			this.plugin.log.add("setup saved", {
				files: result.createdFiles.length, pages: result.pagesEnabled, warnings: result.warnings.length,
			});
			this.plugin.settings.homepage = { path, previous: homepage.previous };
			try {
				await homepage.save(homepage.before, homepage.text);
			} catch {
				result.warnings.push(`GitHub was updated. Set permalink: /index manually in ${path} before publishing again.`);
			}
			this.setupRows = [
				...(this.mode === "create" ? [{ label: "Created repository", state: "done" as const }] : []),
				this.pagesRow(result.pagesEnabled),
				{ label: "Committed Glint project files", state: "done" as const },
			];
			this.plugin.settings.repo = {
				owner: repo.owner.login || owner,
				name: repo.name,
				branch: this.branch,
				contentFolder: this.contentFolder,
			};
			try {
				const config = await this.plugin.siteSettings.load(this.plugin.settings.repo);
				if (config.exists) {
					this.pageTitle = config.pageTitle || this.pageTitle;
					this.baseUrl = config.baseUrl || this.baseUrl;
					syncExcludedFolders(
						this.plugin.settings,
						ignorePatternFolders(config.ignorePatterns),
					);
				}
			} catch {
				// Keep the setup values if the updated remote config cannot be loaded.
			}
			this.plugin.settings.siteCache = { pageTitle: this.pageTitle, baseUrl: this.baseUrl };
			await this.plugin.saveSettings();
		} catch (error) {
			this.plugin.log.error("setup failed", error);
			this.error = setupErrorMessage(error);
		} finally {
			this.busy = false;
			this.render();
		}
	}

	private pagesRow(enabled: boolean): SetupRow {
		return {
			label: enabled
				? "Configured GitHub Pages for GitHub Actions"
				: "Configure GitHub Pages manually",
			state: "done",
			detail: enabled ? undefined : "Needs action",
		};
	}

	private renderFooter(el: HTMLElement): void {
		const footer = el.createDiv({ cls: "glint-wizard-footer" });
		const note = footer.createSpan({ cls: "glint-muted" });
		note.setText(this.footerNote());
		if (this.step > 0 && (this.step < 4 || (!this.busy && !this.setupResult))) {
			createButton(footer, "Back").addEventListener("click", () => {
				this.step = (this.step - 1) as Step;
				this.error = "";
				this.render();
			});
		}
		if (this.setupResult) {
			createButton(footer, "Open live site", { icon: "external-link" }).addEventListener("click", () => {
				const url = this.plugin.getSiteUrl();
				if (url) openExternal(url);
			});
			createButton(footer, "Publish notes", { cta: true }).addEventListener("click", () => {
				this.close();
				this.plugin.openPublishChanges();
			});
			return;
		}
		if (this.busy) return;
		const primary = createButton(footer, this.primaryLabel(), { cta: true });
		primary.disabled = !this.canContinue();
		primary.addEventListener("click", () => void this.advance());
	}

	private footerNote(): string {
		if (this.step === 4) return this.setupResult ? "Setup complete" : "This usually takes a few seconds…";
		return `Step ${this.step + 1} of 5 · ${STEP_LABELS[this.step]}`;
	}

	private primaryLabel(): string {
		switch (this.step) {
			case 0:
				return this.plugin.isLoggedIn ? "Continue" : "Waiting for sign-in";
			case 1:
				return "Continue";
			case 2:
				return "Continue";
			case 3:
				return "Set up site";
			case 4:
				return this.setupResult ? "Done" : this.error ? "Retry" : "Start setup";
		}
	}

	private canContinue(): boolean {
		switch (this.step) {
			case 0:
				return this.plugin.isLoggedIn;
			case 1:
				return Boolean(this.installation);
			case 2:
				if (this.mode === "existing") return Boolean(this.selectedRepo);
				return Boolean(this.repoName.trim());
			case 3:
				return (
					!homeStatus(this.plugin).conflict && Boolean(homeStatus(this.plugin).path || this.chosenHome) &&
					Boolean(this.pageTitle.trim()) &&
					Boolean(this.branch.trim()) &&
					Boolean(this.contentFolder.trim()) &&
					normalizeBaseUrl(this.baseUrl) !== null
				);
			case 4:
				return true;
		}
	}

	private async advance(): Promise<void> {
		this.error = "";
		if (this.step === 0 && !this.user && this.plugin.isLoggedIn) {
			await this.loadUser();
		}
		if (this.step === 2 && this.mode === "create") {
			const owner = this.user?.login ?? this.plugin.settings.user?.login ?? "";
			this.baseUrl = defaultBaseUrl(owner, this.repoName.trim());
		}
		if (this.step === 2 && this.mode === "existing" && this.selectedRepo) {
			this.baseUrl = this.baseUrl || defaultBaseUrl(this.selectedRepo.owner.login, this.selectedRepo.name);
		}
		if (this.step === 3) {
			if (this.mode === "existing" && this.selectedRepo && !this.configCheckedFor) {
				await this.loadConfig(this.selectedRepo);
			}
			this.step = 4;
			this.render();
			await this.runSetup();
			return;
		}
		if (this.step === 4) {
			await this.runSetup();
			return;
		}
		this.step = (Math.min(this.step + 1, 4) as Step);
		this.render();
		if (this.step === 1 && !this.installationChecked) {
			void this.checkInstallation();
		}
		if (this.step === 2 && this.mode === "existing" && this.repos.length === 0) {
			void this.loadRepos();
		}
	}
}

function setupErrorMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	if (/not found|404/i.test(message)) {
		return "The Glint Publish app cannot access this repository yet. Install it for all repositories, or add this repository to the installation, then run setup again.";
	}
	return message;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}
