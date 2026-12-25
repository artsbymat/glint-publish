import { App, Modal, Notice, Platform, apiVersion } from "obsidian";
import type GlintPublishPlugin from "../main";
import { createButton } from "./kit";

export class DebugLogModal extends Modal {
	constructor(app: App, private readonly plugin: GlintPublishPlugin) {
		super(app);
	}

	onOpen(): void {
		this.modalEl.addClass("glint-log-modal");
		this.setTitle("Debug log");
		const el = this.contentEl;
		el.createEl("p", {
			cls: "glint-muted",
			text: "Copy this log and send it to the developer. It has no file names, note content, repository or account details. Nothing is sent automatically.",
		});
		const text = `${environment(this.plugin.manifest.version)}\n\n${this.plugin.log.text()}`;
		el.createEl("pre", { cls: "glint-log-text", text, attr: { tabindex: "0" } });
		const footer = el.createDiv({ cls: "glint-publish-footer" });
		createButton(footer, "Close").onclick = () => this.close();
		createButton(footer, "Copy log", { cta: true }).onclick = () => {
			navigator.clipboard.writeText(text).then(
				() => new Notice("Log copied."),
				() => new Notice("Could not copy. Select the text and copy it manually."),
			);
		};
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

function environment(version: string): string {
	const system = Platform.isIosApp ? "iOS" : Platform.isAndroidApp ? "Android"
		: Platform.isMacOS ? "macOS" : Platform.isWin ? "Windows" : Platform.isLinux ? "Linux" : "Unknown system";
	return `Glint Publish ${version}\nObsidian ${apiVersion}\n${system}${Platform.isMobile ? ", mobile layout" : ""}`;
}
