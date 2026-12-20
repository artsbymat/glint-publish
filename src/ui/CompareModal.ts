import { Modal, App } from "obsidian";
import type GlintPublishPlugin from "../main";
import { DiffItem } from "../publish/DiffEngine";
import { base64ToBytes, bytesToText, formatBytes } from "../utils/format";
import { isImagePath } from "../utils/paths";
import { mimeTypeFor } from "../utils/mime";
import { createButton, externalLink } from "./kit";
import { diffLines } from "diff";

export class CompareModal extends Modal {
	private localBytes: Uint8Array | null = null;
	private remoteBytes: Uint8Array | null = null;
	private localMissing = false;
	private objectUrls: string[] = [];

	constructor(
		app: App,
		private readonly plugin: GlintPublishPlugin,
		private readonly item: DiffItem,
	) {
		super(app);
	}

	onOpen(): void {
		this.modalEl.addClass("glint-compare-modal");
		this.titleEl.setText("Compare with live");
		this.render();
		void this.load();
	}

	onClose(): void {
		for (const url of this.objectUrls) URL.revokeObjectURL(url);
		this.objectUrls = [];
		this.contentEl.empty();
	}

	private async load(): Promise<void> {
		const repo = this.plugin.settings.repo;
		try {
			const localFile = this.app.vault.getAbstractFileByPath(this.item.path);
			if (localFile && "stat" in localFile) {
				this.localBytes = new Uint8Array(await this.app.vault.readBinary(localFile as never));
			} else {
				this.localMissing = true;
			}
			if (this.item.remoteSha) {
				const blob = await this.plugin.api.getBlob(repo.owner, repo.name, this.item.remoteSha);
				this.remoteBytes = base64ToBytes(blob.content);
			}
			this.render();
		} catch (error) {
			this.contentEl.empty();
			this.contentEl.createEl("p", {
				cls: "glint-error",
				text: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private render(): void {
		const el = this.contentEl;
		el.empty();
		const header = el.createDiv({ cls: "glint-compare-header" });
		header.createDiv({ cls: "glint-compare-path", text: this.item.path });
		header.createSpan({ cls: "glint-compare-meta", text: this.item.bucket });

		if (!this.item.remoteSha) {
			el.createEl("p", { text: "This file is not live yet, so there is nothing to compare." });
			return;
		}
		if (this.localMissing) {
			el.createEl("p", {
				cls: "glint-callout is-warning",
				text: "The local file is missing. Only the live version is available; use it to restore the file.",
			});
			this.renderFooter();
			return;
		}
		if (this.localBytes === null || this.remoteBytes === null) {
			el.createEl("p", { cls: "glint-muted", text: "Loading both versions…" });
			return;
		}

		const localSize = this.localBytes.byteLength;
		const remoteSize = this.remoteBytes.byteLength;
		el.createDiv({
			cls: "glint-compare-sizes",
			text: `Local ${formatBytes(localSize)} · Live ${formatBytes(remoteSize)}`,
		});

		if (isImagePath(this.item.path)) {
			this.renderImages();
		} else if (looksBinary(this.localBytes) || looksBinary(this.remoteBytes)) {
			el.createEl("p", {
				cls: "glint-callout is-warning",
				text: "This file is binary, so only its size can be compared. Open either version to inspect it.",
			});
		} else {
			this.renderText();
		}

		this.renderFooter();
	}

	private renderFooter(): void {
		const footer = this.contentEl.createDiv({ cls: "glint-compare-footer" });
		const open = createButton(footer, "Open local file", { icon: "file-text" });
		open.addEventListener("click", () => {
			void this.app.workspace.openLinkText(this.item.path, "", false);
			this.close();
		});
		if (this.item.remoteSha) {
			const useLive = createButton(footer, "Use live version", {
				warning: true,
				icon: "download",
			});
			useLive.addEventListener("click", () => {
				this.close();
				void this.plugin.confirmUseLiveVersion(this.item);
			});
		}
		const close = createButton(footer, "Close", { cta: true });
		close.addEventListener("click", () => this.close());
		const liveUrl = this.plugin.publishUrlFor(this.item.path);
		if (this.item.remoteSha && liveUrl) externalLink(footer, "Open live site ↗", liveUrl);
	}

	private renderImages(): void {
		if (this.localBytes === null || this.remoteBytes === null) return;
		const grid = this.contentEl.createDiv({ cls: "glint-compare-images" });
		const local = grid.createDiv({ cls: "glint-compare-image" });
		local.createEl("h4", { text: "Local" });
		local.createEl("img", {
			attr: { src: this.objectUrl(this.localBytes, this.item.path), alt: "Local version" },
		});
		const live = grid.createDiv({ cls: "glint-compare-image" });
		live.createEl("h4", { text: "Live on GitHub" });
		live.createEl("img", {
			attr: { src: this.objectUrl(this.remoteBytes, this.item.path), alt: "Live version" },
		});
	}

	private renderText(): void {
		if (this.localBytes === null || this.remoteBytes === null) return;
		const localText = bytesToText(this.localBytes);
		const remoteText = bytesToText(this.remoteBytes);
		const diff = this.contentEl.createDiv({ cls: "glint-diff" });
		if (localText === remoteText) {
			diff.createDiv({ cls: "glint-muted", text: "The files are identical." });
			return;
		}
		const head = diff.createDiv({ cls: "glint-diff-head" });
		head.createSpan({ cls: "glint-diff-number", text: "Local" });
		head.createSpan({ cls: "glint-diff-number", text: "Live" });
		head.createSpan({ cls: "glint-diff-sign" });
		head.createSpan({ cls: "glint-diff-text", text: "Changes from live to local" });
		let oldLine = 1;
		let newLine = 1;
		for (const part of safeDiff(localText, remoteText)) {
			const lines = part.value.split("\n");
			if (lines[lines.length - 1] === "") lines.pop();
			for (const line of lines) {
				const row = diff.createDiv({
					cls: `glint-diff-line ${part.added ? "is-added" : part.removed ? "is-removed" : "is-context"}`,
				});
				row.createSpan({
					cls: "glint-diff-number",
					text: part.added ? "" : String(oldLine),
				});
				row.createSpan({
					cls: "glint-diff-number",
					text: part.removed ? "" : String(newLine),
				});
				row.createSpan({
					cls: "glint-diff-sign",
					text: part.added ? "+" : part.removed ? "-" : " ",
				});
				row.createSpan({ cls: "glint-diff-text", text: line || " " });
				if (!part.added) oldLine += 1;
				if (!part.removed) newLine += 1;
			}
		}
	}

	private objectUrl(bytes: Uint8Array, path: string): string {
		const blob = new Blob([new Uint8Array(bytes)], { type: mimeTypeFor(path) });
		const url = URL.createObjectURL(blob);
		this.objectUrls.push(url);
		return url;
	}
}

function safeDiff(localText: string, remoteText: string): ReturnType<typeof diffLines> {
	return diffLines(localText, remoteText);
}

function looksBinary(bytes: Uint8Array): boolean {
	const limit = Math.min(bytes.length, 8000);
	for (let index = 0; index < limit; index += 1) {
		if (bytes[index] === 0) return true;
	}
	return false;
}
