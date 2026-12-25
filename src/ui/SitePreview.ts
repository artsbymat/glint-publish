import { ConfirmationModal, FileSystemAdapter, Menu, Notice } from "obsidian";
import type GlintPublishPlugin from "../main";
import { buildPreviewConfig } from "../site/GlintProject";
import type { RunningPreview } from "../site/LocalGlint";
import { StatusBarView } from "./StatusBar";
import { openExternal } from "./kit";

/** Builds the site on this computer and keeps it up to date while notes change. Desktop only. */
export class SitePreview {
	private abort: AbortController | null = null;
	private running: RunningPreview | null = null;
	private statusEl: HTMLElement | null = null;
	onChange: (() => void) | null = null;

	constructor(private readonly plugin: GlintPublishPlugin) {}

	get state(): "off" | "starting" | "running" {
		return this.running ? "running" : this.abort ? "starting" : "off";
	}

	async open(): Promise<void> {
		if (this.running) {
			openExternal(this.running.url);
			return;
		}
		if (this.abort) {
			new Notice("The preview is still being built.");
			return;
		}
		const { app, api, log, settings, siteSettings } = this.plugin;
		if (!this.plugin.isLoggedIn || !this.plugin.isSiteConfigured) {
			this.plugin.openOnboarding();
			return;
		}
		const adapter = app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) return;
		const abort = this.abort = new AbortController();
		this.changed();
		try {
			const site = await siteSettings.loadBuild(settings.repo);
			const version = site.version ?? await api.getLatestGlintVersion();
			// Node modules do not exist on mobile, so this loads only when it is used.
			const glint = await import("../site/LocalGlint");
			if (!glint.isInstalled(version)) {
				abort.signal.throwIfAborted();
				if (!await this.confirmDownload(version)) return;
				abort.signal.throwIfAborted();
				new Notice("Downloading Glint…");
				await glint.install(version);
			}
			abort.signal.throwIfAborted();
			new Notice("Building the preview. A large vault can take a minute.");
			log.add("site preview started");
			const running = await glint.startPreview({
				version,
				vaultPath: adapter.getBasePath(),
				config: buildPreviewConfig(site.config, [...settings.filters.excluded, app.vault.configDir]),
				signal: abort.signal,
				onExit: () => {
					this.running = null;
					this.changed();
					log.add("site preview failed");
					new Notice("The preview stopped. Start it again to continue.");
				},
			});
			// It can become ready in the same moment it is cancelled.
			abort.signal.throwIfAborted();
			this.running = running;
			log.add("site preview ready");
			openExternal(running.url);
		} catch (error) {
			if (abort.signal.aborted) return;
			log.error("site preview failed", error);
			new Notice(error instanceof Error ? error.message : String(error));
		} finally {
			if (this.abort === abort) this.abort = null;
			this.changed();
		}
	}

	stop(): void {
		this.abort?.abort();
		this.abort = null;
		this.running?.stop();
		this.running = null;
		this.changed();
	}

	async installedVersions(): Promise<string[]> {
		return (await import("../site/LocalGlint")).installedVersions();
	}

	async removeGlint(): Promise<void> {
		this.stop();
		await (await import("../site/LocalGlint")).removePrograms();
	}

	private confirmDownload(version: string): Promise<boolean> {
		return new Promise(resolve => {
			const modal = new ConfirmationModal(this.plugin.app)
				.setTitle("Download Glint?")
				.setContent(`The preview needs Glint ${version}, the program that builds your site. It is about 15 MB and comes from github.com/artsbymat/glint. It runs only on this computer and stops when you close Obsidian.`);
			modal.addButton(button => button.setButtonText("Download").setCta().onClick(() => resolve(true)));
			modal.addCancelButton("Cancel");
			// Closing runs before the button's own action.
			modal.setCloseCallback(() => window.setTimeout(() => resolve(false)));
			modal.open();
		});
	}

	private changed(): void {
		this.updateStatusBar();
		this.onChange?.();
	}

	private updateStatusBar(): void {
		const state = this.state;
		this.statusEl?.remove();
		this.statusEl = null;
		if (state === "off") return;
		this.statusEl = this.plugin.addStatusBarItem();
		const view = new StatusBarView(this.statusEl, () => this.showMenu());
		if (state === "running") view.set("ready", "monitor-play", "Preview", "Your site preview is running. Click to open or stop it.");
		else view.set("busy", "loader", "Building preview", "Click to cancel the preview.");
	}

	private showMenu(): void {
		const menu = new Menu();
		if (this.running) {
			menu.addItem(item => item.setTitle("Open preview").setIcon("external-link").onClick(() => void this.open()));
		}
		menu.addItem(item => item.setTitle(this.running ? "Stop preview" : "Cancel preview").setIcon("square").onClick(() => this.stop()));
		const box = this.statusEl?.getBoundingClientRect();
		if (box) menu.showAtPosition({ x: box.left, y: box.top });
	}
}
