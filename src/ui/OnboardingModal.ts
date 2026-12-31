import { inspectNote } from "../site/Homepage";
import { chooseHome, confirmHome, homeStatus, initialHome } from "./StartHere";
import { App, Modal, Notice, setIcon } from "obsidian";
import type GlintPublishPlugin from "../main";
import { DEFAULT_PAGE_TITLE, GITHUB_WEB, GLINT_APP_INSTALL_URL, WORKFLOW_PATH } from "../constants";
import { DeviceCodeResponse, DeviceFlowError, pollForAccessToken, startDeviceFlow } from "../auth/DeviceFlowAuth";
import { GitHubRepo, GitHubUser } from "../github/GitHubApi";
import { LoadedConfig } from "../site/SiteSettingsService";
import { ignorePatternFolders } from "../site/GlintProject";
import { SetupResult } from "../site/OnboardingService";
import { BuildState } from "../publish/BuildStatus";
import { clearSession, normalizeFolder, siteKey, syncExcludedFolders } from "../settings";
import { defaultBaseUrl, normalizeBaseUrl } from "../utils/paths";
import { createButton, openExternal } from "./kit";

type Step = "connect" | "site" | "create";
type RowState = "pending" | "active" | "done" | "failed";

const STEPS: Step[] = ["connect", "site", "create"];

export class OnboardingModal extends Modal {
	private step: Step = "connect";
	private user: GitHubUser | null = null;
	private installed = false;
	private accessError = "";
	private checkingAccess = false;
	private stopFocus: (() => void) | null = null;

	private device: DeviceCodeResponse | null = null;
	private authState: "idle" | "polling" | "error" = "idle";
	private authError = "";
	private pollAbort: AbortController | null = null;

	private mode: "create" | "existing" = "create";
	private repos: GitHubRepo[] = [];
	private reposLoading = false;
	private selectedRepo: GitHubRepo | null = null;
	private createdRepo: GitHubRepo | null = null;
	private useSubpath = true;
	private subpathName = "notes";
	private isPrivate = false;
	private branch = "main";
	private contentFolder = "content";
	private pageTitle = DEFAULT_PAGE_TITLE;
	/** Empty until the user enters their own address. */
	private customAddress = "";
	private moreOpen = false;

	private config: LoadedConfig | null = null;
	private configLoading = "";
	private chosenHome = "";
	private disableExplicitPublish = false;

	private busy = false;
	private error = "";
	private notice = "";
	private setupResult: SetupResult | null = null;
	private build: BuildState | null = null;
	private unsubscribeBuild: (() => void) | null = null;
	private refreshPrimary: (() => void) | null = null;
	private closed = false;

	constructor(
		app: App,
		private readonly plugin: GlintPublishPlugin,
		private readonly refreshSettings?: () => void,
	) {
		super(app);
	}

	private get excluded(): string[] {
		return this.config?.exists ? ignorePatternFolders(this.config.ignorePatterns) : ["private", "templates", ...this.plugin.settings.filters.excluded];
	}

	private get ownerLogin(): string {
		return this.user?.login ?? this.plugin.settings.user?.login ?? "";
	}

	/** The one repository name GitHub serves without a path. */
	private get rootName(): string {
		const owner = this.ownerLogin.toLowerCase();
		return owner ? `${owner}.github.io` : "";
	}

	private get repoName(): string {
		return this.useSubpath || !this.rootName ? this.subpathName.trim() : this.rootName;
	}

	private get action(): string {
		return this.mode === "create" ? "Create site" : "Connect site";
	}

	private get address(): string {
		if (this.config?.exists && this.config.baseUrl) return this.config.baseUrl;
		if (this.customAddress.trim()) return this.customAddress.trim();
		return this.mode === "existing" && this.selectedRepo
			? defaultBaseUrl(this.selectedRepo.owner.login, this.selectedRepo.name)
			: defaultBaseUrl(this.ownerLogin || "owner", this.repoName);
	}

	onOpen(): void {
		this.modalEl.addClass("glint-onboarding-modal");
		this.titleEl.setText("Create your site");
		// Settings can live in a separate window, so listen where this dialog is.
		const win = this.modalEl.ownerDocument.defaultView ?? window;
		const onFocus = (): void => {
			if (this.step === "connect" && this.plugin.isLoggedIn && !this.installed) void this.checkAccess(3);
		};
		win.addEventListener("focus", onFocus);
		this.stopFocus = () => win.removeEventListener("focus", onFocus);
		this.render();
		if (this.plugin.isLoggedIn) void this.loadUser().then(() => this.checkAccess());
	}

	onClose(): void {
		this.closed = true;
		this.pollAbort?.abort();
		this.unsubscribeBuild?.();
		this.stopFocus?.();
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
		this.refreshPrimary = null;
		const index = STEPS.indexOf(this.step);
		const progress = el.createDiv({
			cls: "glint-wizard-progress",
			attr: { role: "img", "aria-label": `Step ${index + 1} of ${STEPS.length}` },
		});
		STEPS.forEach((_, at) => progress.createSpan({ cls: at <= index ? "is-done" : "" }));
		if (this.step === "connect") this.renderConnect(el);
		else if (this.step === "site") this.renderSite(el);
		else this.renderCreate(el);
	}

	private renderIntro(el: HTMLElement, title: string, text: string): void {
		const intro = el.createDiv({ cls: "glint-wizard-intro" });
		intro.createEl("h3", { text: title });
		intro.createEl("p", { cls: "glint-muted", text });
	}

	private renderCallout(el: HTMLElement, kind: "error" | "warning", text: string): HTMLElement {
		const callout = el.createDiv({ cls: `glint-callout is-${kind}` });
		setIcon(callout.createSpan({ cls: "glint-callout-icon" }), "alert-triangle");
		callout.createSpan({ text });
		return callout;
	}

	private renderBusy(el: HTMLElement, text: string): void {
		const status = el.createDiv({ cls: "glint-wizard-wait", attr: { role: "status" } });
		status.createDiv({ cls: "glint-spinner" });
		status.createSpan({ cls: "glint-muted", text });
	}

	private renderAccount(el: HTMLElement): void {
		if (!this.ownerLogin) return;
		const account = el.createDiv({ cls: "glint-wizard-account glint-muted" });
		account.createSpan({ text: `Signed in as ${this.ownerLogin}` });
		createButton(account, "Log out").onclick = () => this.plugin.confirmLogout(() => {
			this.user = null;
			this.installed = false;
			this.repos = [];
			this.selectedRepo = null;
			this.createdRepo = null;
			this.config = null;
			this.mode = "create";
			this.error = "";
			this.step = "connect";
			this.render();
		});
	}

	private renderConnect(el: HTMLElement): void {
		if (this.plugin.isLoggedIn) {
			this.renderAccess(el);
			return;
		}
		if (this.device && this.authState === "polling") {
			const { userCode, verificationUri } = this.device;
			this.renderIntro(el, "Enter this code on GitHub", "Come back here when you are done.");
			el.createDiv({ cls: "glint-device-code-value", text: userCode });
			this.renderBusy(el, "Waiting for GitHub…");
			const footer = this.renderFooter(el);
			createButton(footer, "Copy code and open GitHub", { cta: true, icon: "external-link" }).onclick = async () => {
				try {
					await navigator.clipboard.writeText(userCode);
				} catch {
					// The code stays on screen, so it can be typed instead.
				}
				openExternal(verificationUri || `${GITHUB_WEB}/login/device`);
			};
			return;
		}
		this.renderIntro(el, "Connect GitHub", "Your site is stored in your own GitHub account. It is free.");
		if (this.authError) this.renderCallout(el, "error", this.authError);
		const footer = this.renderFooter(el);
		const button = createButton(footer, this.authError ? "Try again" : "Sign in with GitHub", { cta: true, icon: "github" });
		button.disabled = this.authState === "polling";
		button.onclick = () => void this.startLogin();
	}

	private async startLogin(): Promise<void> {
		this.error = "";
		this.authError = "";
		this.authState = "polling";
		this.plugin.log.add("sign-in started");
		this.pollAbort?.abort();
		this.pollAbort = new AbortController();
		this.device = null;
		this.render();
		try {
			this.device = await startDeviceFlow();
			if (this.closed) return;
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
			await this.checkAccess();
		} catch (error) {
			if (error instanceof DeviceFlowError && error.code === "aborted") return;
			this.plugin.log.error("sign-in failed", error);
			this.authState = "error";
			this.authError = error instanceof Error ? error.message : String(error);
			this.render();
		}
	}

	private renderAccess(el: HTMLElement): void {
		if (this.checkingAccess) {
			this.renderBusy(el, "Checking your GitHub account…");
			return;
		}
		this.renderIntro(el, "Allow access", "Let Glint Publish save your site to GitHub. Choose “All repositories” when GitHub asks.");
		if (this.accessError || this.authError) this.renderCallout(el, "error", this.accessError || this.authError);
		this.renderAccount(el);
		const footer = this.renderFooter(el);
		createButton(footer, "Check again").onclick = () => void this.checkAccess();
		createButton(footer, "Continue on GitHub", { cta: true, icon: "external-link" }).onclick = () => openExternal(GLINT_APP_INSTALL_URL);
	}

	private async checkAccess(attempts = 1): Promise<void> {
		if (this.checkingAccess || this.closed || !this.plugin.isLoggedIn) return;
		this.checkingAccess = true;
		this.accessError = "";
		this.render();
		try {
			for (let attempt = 0; attempt < attempts && !this.closed; attempt += 1) {
				this.installed = (await this.plugin.onboarding.checkInstallation()).installed;
				if (this.installed) break;
				if (attempt < attempts - 1) await delay(1200);
			}
			if (this.installed) {
				if (await this.resumeSite()) return;
				this.repos = await this.plugin.onboarding.listAllRepos();
				if (this.takenRepo(this.rootName)) this.useSubpath = true;
				this.step = "site";
			}
		} catch (error) {
			this.plugin.log.error("app check failed", error);
			this.installed = false;
			this.accessError = error instanceof Error ? error.message : String(error);
		} finally {
			this.checkingAccess = false;
			this.render();
		}
	}

	/** Signing in again keeps the saved site, unless its repository was deleted. */
	private async resumeSite(): Promise<boolean> {
		if (!this.plugin.isSiteConfigured) return false;
		const { settings } = this.plugin;
		const { owner, name } = settings.repo;
		if (await this.plugin.onboarding.repositoryExists(owner, name)) {
			if (!this.closed) this.leaveConnected();
			return true;
		}
		// Folder choices stay, so nothing the user excluded becomes publishable.
		this.plugin.settings = { ...clearSession(settings), user: settings.user, filters: settings.filters };
		await this.plugin.saveSettings();
		this.notice = `${owner}/${name} is no longer on GitHub. Set up your site again.`;
		return false;
	}

	private leaveConnected(): void {
		const { owner, name } = this.plugin.settings.repo;
		new Notice(`This vault is connected to ${owner}/${name}.`);
		this.close();
	}

	/** An existing repository with this name, unless this setup created it. */
	private takenRepo(name: string): GitHubRepo | null {
		const full = `${this.ownerLogin}/${name}`.toLowerCase();
		if (!name || this.createdRepo?.full_name.toLowerCase() === full) return null;
		return this.repos.find(repo => repo.full_name.toLowerCase() === full) ?? null;
	}

	private renderSite(el: HTMLElement): void {
		this.renderIntro(el, "Your site", "You can change most of this later in Settings.");
		if (this.error) this.renderCallout(el, "error", this.error);
		else if (this.notice) this.renderCallout(el, "warning", this.notice);
		const tabs = el.createDiv({ cls: "glint-tabs glint-destination-actions" });
		for (const mode of ["create", "existing"] as const) {
			const button = createButton(tabs, mode === "create" ? "New site" : "Existing site",
				{ cls: "glint-tab", cta: this.mode === mode });
			button.setAttribute("aria-pressed", String(this.mode === mode));
			button.onclick = () => {
				if (this.mode === mode) return;
				this.mode = mode;
				this.error = "";
				this.customAddress = "";
				const root = this.repos.find(repo => repo.full_name.toLowerCase() === `${this.ownerLogin}/${this.rootName}`.toLowerCase());
				this.selectRepo(mode === "existing" ? this.selectedRepo ?? root ?? null : null);
			};
		}
		if (this.mode === "existing") this.renderExisting(el);
		else this.renderAddress(el);
		if (this.mode === "create" || (this.selectedRepo && !this.configLoading)) {
			if (!this.config?.exists) {
				this.renderText(el, "Site title", this.pageTitle, value => { this.pageTitle = value; });
			}
			this.renderHomepage(el);
			this.renderMore(el);
		}
		this.renderAccount(el);
		const footer = this.renderFooter(el);
		const primary = createButton(footer, this.action, { cta: true });
		primary.onclick = () => void this.runSetup();
		this.refreshPrimary = () => { primary.disabled = !this.canCreate(); };
		this.refreshPrimary();
	}

	private renderText(
		parent: HTMLElement, label: string, value: string, change: (value: string) => void, placeholder = "",
	): HTMLInputElement {
		const field = parent.createEl("label", { cls: "glint-field" });
		field.createSpan({ cls: "glint-field-label", text: label });
		const input = field.createEl("input", { cls: "glint-input", attr: { type: "text", placeholder } });
		input.value = value;
		input.oninput = () => {
			change(input.value);
			this.refreshPrimary?.();
		};
		return input;
	}

	private renderAddress(el: HTMLElement): void {
		const field = el.createDiv({ cls: "glint-field", attr: { role: "radiogroup", "aria-label": "Site address" } });
		field.createSpan({ cls: "glint-field-label", text: "Site address" });
		const taken = Boolean(this.takenRepo(this.rootName));
		const option = (subpath: boolean, label: string, hint = ""): void => {
			const row = field.createEl("label", { cls: "glint-radio" });
			const input = row.createEl("input", { attr: { type: "radio", name: "glint-address" } });
			input.checked = this.useSubpath === subpath;
			input.disabled = !subpath && (taken || !this.rootName);
			input.onchange = () => {
				this.useSubpath = subpath;
				this.error = "";
				this.render();
			};
			const text = row.createDiv({ cls: "glint-radio-text" });
			text.createSpan({ cls: "glint-radio-label", text: label });
			if (hint) text.createSpan({ cls: "glint-radio-hint", text: hint });
		};
		option(false, this.rootName, taken ? "Already in use. Choose Existing site to use it." : "");
		option(true, `${this.rootName}/${this.useSubpath ? this.subpathName.trim() || "…" : "…"}`);
		if (!this.useSubpath) return;
		const note = createSpan({ cls: "glint-error" });
		const check = (): void => {
			const name = this.subpathName.trim();
			field.querySelectorAll(".glint-radio-label")[1]?.setText(`${this.rootName}/${name || "…"}`);
			note.setText(!name ? "" : !isRepoName(name) ? "Use only letters, numbers, dots, dashes and underscores."
				: this.takenRepo(name) ? "This name is already in use. Choose Existing site to use it." : "");
		};
		const input = this.renderText(field, "Name", this.subpathName, value => {
			this.subpathName = value;
			check();
		});
		input.setAttribute("aria-label", "Name in the address");
		field.append(note);
		check();
	}

	private renderExisting(el: HTMLElement): void {
		if (this.reposLoading) {
			this.renderBusy(el, "Loading your repositories…");
			return;
		}
		const field = el.createEl("label", { cls: "glint-field" });
		field.createSpan({ cls: "glint-field-label", text: "GitHub repository" });
		const row = field.createDiv({ cls: "glint-wizard-row" });
		const select = row.createEl("select", { cls: "dropdown" });
		select.createEl("option", { text: this.repos.length ? "Choose…" : "None found", value: "" });
		for (const repo of this.repos) select.createEl("option", { text: repo.full_name, value: repo.full_name });
		select.value = this.selectedRepo?.full_name ?? "";
		select.onchange = () => this.selectRepo(this.repos.find(repo => repo.full_name === select.value) ?? null);
		createButton(row, "Refresh").onclick = (event) => {
			event.preventDefault();
			void this.loadRepos();
		};
		if (!this.selectedRepo) return;
		if (this.configLoading) {
			this.renderBusy(el, "Reading your site…");
			return;
		}
		el.createEl("p", {
			cls: "glint-muted glint-wizard-note",
			text: this.config?.exists
				? `Found “${this.config.pageTitle || this.selectedRepo.name}” at ${this.address}. Its settings stay the same.`
				: "No Glint site here yet. It will be added next to your other files.",
		});
		if (!this.config?.explicitPublish) return;
		const label = el.createEl("label", { cls: "glint-radio" });
		const checkbox = label.createEl("input", { attr: { type: "checkbox" } });
		checkbox.checked = this.disableExplicitPublish;
		checkbox.onchange = () => { this.disableExplicitPublish = checkbox.checked; };
		const text = label.createDiv({ cls: "glint-radio-text" });
		text.createSpan({ cls: "glint-radio-label", text: "Show every note I publish" });
		text.createSpan({ cls: "glint-radio-hint", text: "Apply this setting during your next publish." });
	}

	private renderHomepage(el: HTMLElement): void {
		const status = homeStatus(this.plugin);
		if (status.conflict) {
			this.renderCallout(el, "warning", status.warning);
			return;
		}
		const field = el.createDiv({ cls: "glint-field" });
		field.createSpan({ cls: "glint-field-label", text: "Homepage" });
		const row = field.createDiv({ cls: "glint-wizard-row" });
		const path = status.path ?? this.chosenHome;
		row.createSpan({ cls: path ? "" : "glint-muted", text: path || "The first page visitors see." });
		if (status.path) return;
		createButton(row, path ? "Change" : "Choose note").onclick = () =>
			chooseHome(this.plugin, this.excluded, chosen => {
				this.chosenHome = chosen;
				this.render();
			});
	}

	private renderMore(el: HTMLElement): void {
		const more = el.createEl("details", { cls: "glint-wizard-more" });
		more.open = this.moreOpen;
		more.ontoggle = () => { this.moreOpen = more.open; };
		more.createEl("summary", { text: "More options" });
		if (this.mode === "create") {
			const field = more.createEl("label", { cls: "glint-field" });
			field.createSpan({ cls: "glint-field-label", text: "Source files on GitHub" });
			const select = field.createEl("select", { cls: "dropdown" });
			select.createEl("option", { text: "Public", value: "public" });
			select.createEl("option", { text: "Private (needs a paid GitHub plan)", value: "private" });
			select.value = this.isPrivate ? "private" : "public";
			select.onchange = () => { this.isPrivate = select.value === "private"; };
		} else {
			const branch = this.renderText(more, "Branch", this.branch, value => { this.branch = value.trim(); });
			branch.onchange = () => void this.loadConfig();
		}
		this.renderText(more, "Notes folder", this.contentFolder, value => { this.contentFolder = normalizeFolder(value); });
		if (!this.config?.exists) {
			this.renderText(more, "Your own domain", this.customAddress, value => { this.customAddress = value; }, "example.com");
		}
	}

	private selectRepo(repo: GitHubRepo | null): void {
		this.selectedRepo = repo;
		this.branch = repo?.default_branch || "main";
		this.config = null;
		this.configLoading = "";
		this.disableExplicitPublish = false;
		this.error = "";
		if (repo) void this.loadConfig();
		else this.render();
	}

	private async loadRepos(): Promise<void> {
		this.reposLoading = true;
		this.error = "";
		this.render();
		try {
			this.repos = await this.plugin.onboarding.listAllRepos();
		} catch (error) {
			this.plugin.log.error("repository list failed", error);
			this.error = error instanceof Error ? error.message : String(error);
		} finally {
			this.reposLoading = false;
			this.render();
		}
	}

	private async loadConfig(): Promise<void> {
		const repo = this.selectedRepo;
		if (!repo) return;
		const key = `${repo.full_name}/${this.branch}`;
		this.configLoading = key;
		this.config = null;
		this.error = "";
		this.render();
		let config: LoadedConfig | null = null;
		let message = "";
		try {
			config = await this.plugin.siteSettings.load({
				owner: repo.owner.login, name: repo.name, branch: this.branch, contentFolder: this.contentFolder,
			});
		} catch (error) {
			// A new repository has no branch yet. Setup creates it.
			const status = error instanceof Error && "status" in error ? error.status : 0;
			if ((status !== 404 && status !== 409) || this.branch !== repo.default_branch) {
				this.plugin.log.error("settings failed", error);
				message = error instanceof Error ? error.message : String(error);
			}
		}
		if (key !== this.configLoading) return;
		this.configLoading = "";
		this.config = config;
		this.error = message;
		this.render();
	}

	private canCreate(): boolean {
		const home = homeStatus(this.plugin);
		if (home.conflict || !(home.path ?? this.chosenHome)) return false;
		if (!this.branch.trim() || !this.contentFolder.trim() || normalizeBaseUrl(this.address) === null) return false;
		if (!this.config?.exists && !this.pageTitle.trim()) return false;
		return this.mode === "existing" ? Boolean(this.selectedRepo) && !this.configLoading
			: isRepoName(this.repoName) && !this.takenRepo(this.repoName);
	}

	private renderCreate(el: HTMLElement): void {
		const phase = this.build?.phase;
		const buildFailed = phase === "failure" || phase === "cancelled";
		const needsPages = this.setupResult !== null && !this.setupResult.pagesEnabled;
		const awaiting = this.setupResult?.awaitingPublish === true;
		const ready = this.setupResult !== null && !needsPages && (awaiting || !this.build || phase === "success");
		const failed = Boolean(this.error) || buildFailed;
		const status = el.createDiv({ cls: "glint-status", attr: { role: "status" } });
		if (failed || needsPages || ready) {
			setIcon(status.createDiv({ cls: `glint-status-icon ${ready ? "is-done" : failed ? "is-failed" : "is-waiting"}` }),
				ready ? "check" : failed ? "x" : "arrow-right");
		} else status.createDiv({ cls: "glint-spinner" });
		status.createDiv({
			cls: "glint-status-title",
			text: ready ? (awaiting ? "Choose what to publish" : "Your site is ready") : needsPages ? "One step left" : failed ? "Setup did not finish" : "Creating your site…",
		});
		status.createDiv({
			cls: "glint-status-message glint-muted",
			text: ready ? (awaiting ? "Your homepage goes online after your first publish." : this.address)
				: needsPages ? "On GitHub, set Source to “GitHub Actions”. Then publish your notes."
				: this.error ? this.error
				: buildFailed ? "Your site was saved, but GitHub could not build it."
				: this.setupResult ? "This takes a few minutes. You can close this window." : "Keep this window open.",
		});
		if (!needsPages && !ready) {
			const rows = el.createDiv({ cls: "glint-setup-list glint-status-steps" });
			const saved = this.setupResult !== null;
			this.renderRow(rows, "Save to GitHub", saved ? "done" : this.error ? "failed" : "active");
			this.renderRow(rows, "Build your site", buildFailed ? "failed" : saved ? "active" : "pending");
		}
		for (const warning of this.setupResult?.warnings ?? []) {
			// The heading above already explains how to finish the Pages setup.
			if (!needsPages || !warning.startsWith("GitHub Pages")) this.renderCallout(el, "warning", warning);
		}
		if (this.busy) return;
		const footer = this.renderFooter(el);
		if (!this.setupResult) {
			createButton(footer, "Back").onclick = () => {
				this.step = "site";
				this.error = "";
				this.render();
			};
			createButton(footer, "Try again", { cta: true }).onclick = () => void this.runSetup();
			return;
		}
		const { owner, name } = this.plugin.settings.repo;
		if (needsPages) {
			createButton(footer, "Open GitHub", { icon: "external-link" }).onclick = () => openExternal(`${GITHUB_WEB}/${owner}/${name}/settings/pages`);
		} else if (buildFailed) {
			createButton(footer, "View on GitHub", { icon: "external-link" }).onclick = () =>
				openExternal(this.build?.run?.html_url ?? `${GITHUB_WEB}/${owner}/${name}/actions`);
		} else if (ready && !awaiting) {
			createButton(footer, "Open site", { icon: "external-link" }).onclick = () => this.plugin.openLiveSite();
		}
		createButton(footer, awaiting ? "Choose files" : "Publish notes", { cta: true }).onclick = () => this.chooseFiles();
	}

	private chooseFiles(): void {
		this.close();
		this.plugin.openPublishChanges();
	}

	private renderRow(parent: HTMLElement, label: string, state: RowState): void {
		const row = parent.createDiv({ cls: "glint-setup-row" });
		const icon = { pending: "circle", active: "loader", done: "check", failed: "x" }[state];
		const spoken = { pending: "Waiting", active: "In progress", done: "Done", failed: "Failed" }[state];
		setIcon(row.createSpan({ cls: `glint-setup-icon is-${state}`, attr: { role: "img", "aria-label": spoken } }), icon);
		row.createSpan({ text: label });
	}

	private renderFooter(el: HTMLElement): HTMLElement {
		return el.createDiv({ cls: "glint-dialog-footer" });
	}

	private async runSetup(): Promise<void> {
		if (this.busy || this.setupResult) return;
		// Another window may have finished setup meanwhile.
		if (this.plugin.isLoggedIn && this.plugin.isSiteConfigured) {
			this.leaveConnected();
			return;
		}
		this.error = "";
		if (this.contentFolder === "." || this.contentFolder.includes("..")) {
			this.error = "Enter a folder name such as content.";
			this.step = "site";
			this.render();
			return;
		}
		const creating = this.mode === "create";
		this.plugin.log.add("setup started", { newRepository: creating });
		this.busy = true;
		try {
			const path = homeStatus(this.plugin).path || this.chosenHome;
			let homepage: Awaited<ReturnType<typeof initialHome>>;
			try {
				homepage = await initialHome(this.plugin, path, this.excluded);
			} catch (error) {
				this.step = "site";
				throw error;
			}
			if (this.closed) {
				this.step = "site";
				return;
			}
			const pageTitle = this.config?.exists ? this.config.pageTitle : this.pageTitle.trim();
			const baseUrl = normalizeBaseUrl(this.address) ?? this.address;
			this.step = "create";
			this.render();
			let repo = this.selectedRepo;
			if (creating) {
				if (this.createdRepo?.name.toLowerCase() !== this.repoName.toLowerCase()) {
					this.createdRepo = await this.plugin.onboarding.createRepository(this.repoName, this.isPrivate, `https://${baseUrl}`);
				}
				repo = this.createdRepo;
				this.branch = repo?.default_branch || "main";
			}
			if (!repo) throw new Error("Choose a repository first.");
			const preparedHome = this.config?.exists && !this.config.explicitPublish ? homepage : {
				...homepage, text: inspectNote(homepage.text).markForPublish(),
			};
			const result = await this.plugin.onboarding.setup({
				homepage: preparedHome,
				confirmReplacement: message => confirmHome(this.app, message, "Replace files on GitHub"),
				repo,
				branch: this.branch,
				contentFolder: this.contentFolder,
				pageTitle,
				baseUrl,
				configDir: this.app.vault.configDir,
			});
			this.plugin.log.add("setup saved", {
				files: result.createdFiles.length, pages: result.pagesEnabled, warnings: result.warnings.length,
			});
			this.plugin.settings.homepage = { path, previous: homepage.previous };
			try {
				await homepage.save(homepage.before, preparedHome.text);
			} catch {
				result.warnings.push(`Setup was saved, but ${path} changed meanwhile. Add permalink: /index to it before you publish again.`);
			}
			if (result.awaitingPublish) {
				this.plugin.settings.pendingHome = [path];
				this.plugin.settings.firstPublish = true;
			}
			await this.saveSite(repo, pageTitle, baseUrl);
			this.setupResult = result;
			if (result.awaitingPublish) {
				if (!this.closed && result.pagesEnabled && !result.warnings.length) this.chooseFiles();
			} else if (result.commitSha && result.pagesEnabled) {
				this.build = { phase: "waiting" };
				this.plugin.buildWatcher.watch(repo.owner.login, repo.name, result.commitSha, WORKFLOW_PATH);
				if (!this.closed) {
					this.unsubscribeBuild = this.plugin.buildWatcher.subscribe((state) => {
						const changed = this.build?.phase !== state.phase;
						this.build = state;
						if (changed) this.render();
					});
				}
			}
		} catch (error) {
			this.plugin.log.error("setup failed", error);
			this.error = setupErrorMessage(error);
		} finally {
			this.busy = false;
			this.render();
		}
	}

	private async saveSite(repo: GitHubRepo, pageTitle: string, baseUrl: string): Promise<void> {
		const { settings } = this.plugin;
		settings.repo = {
			owner: repo.owner.login || this.ownerLogin, name: repo.name, branch: this.branch, contentFolder: this.contentFolder,
		};
		settings.siteCache = { pageTitle, baseUrl };
		if (this.disableExplicitPublish && this.config?.explicitPublish) {
			const pending = settings.pendingSites ??= {};
			const key = siteKey(settings.repo);
			pending[key] = { ...pending[key], features: { ...pending[key]?.features, "explicit-publish": false } };
		}
		try {
			const config = await this.plugin.siteSettings.load(settings.repo);
			if (config.exists) {
				settings.siteCache = { pageTitle: config.pageTitle || pageTitle, baseUrl: config.baseUrl || baseUrl };
				syncExcludedFolders(settings, ignorePatternFolders(config.ignorePatterns));
			}
		} catch {
			// Keep the setup values if the updated remote config cannot be loaded.
		}
		await this.plugin.saveSettings();
	}
}

function isRepoName(name: string): boolean {
	return /^[a-z0-9._-]{1,100}$/i.test(name) && name !== "." && name !== "..";
}

function setupErrorMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	if (/not found|404/i.test(message)) {
		return "Glint Publish cannot access this site on GitHub yet. In GitHub, allow it to use all repositories, then try again.";
	}
	return message;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}
