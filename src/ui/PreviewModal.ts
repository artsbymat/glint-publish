import { assets, readLocal } from "../site/Customization";
import { isRemovalBucket } from "../publish/PublishPlan";
import { PublishScreen } from "./PublishView";
import { App, Component, MarkdownRenderer, getFrontMatterInfo, setIcon } from "obsidian";
import type GlintPublishPlugin from "../main";
import type { RepoSettings } from "../settings";
import { gitBlobSha } from "../publish/BlobHash";
import { DiffItem } from "../publish/DiffEngine";
import { buildTextDiff, looksBinary, TextDiff } from "../publish/TextDiff";
import { base64ToBytes, bytesToText, formatBytes } from "../utils/format";
import { baseName, isImagePath, isMarkdownPath, parentFolder } from "../utils/paths";
import { mimeTypeFor } from "../utils/mime";
import { createBadge, createButton, createIconButton, openExternal } from "./kit";

type PreviewMode = "Read" | "Source" | "Changes";

interface ReviewEntry {
	item: DiffItem;
	state: "idle" | "loading" | "ready" | "error";
	diff: TextDiff | null;
	localBytes: Uint8Array | null;
	remoteBytes: Uint8Array | null;
	error: string;
}

interface PreviewOptions {
	/** The files are awaiting confirmation: verify them and step through them instead of offering file actions. */
	review?: boolean;
	start?: number;
	onOpenFile?: () => void;
	readConfiguration?: (path: string) => Uint8Array | undefined;
}

export class PreviewModal extends PublishScreen {
	private readonly entries: ReviewEntry[];
	private index: number;
	private objectUrls: string[] = [];
	private destroyed = false;
	private previewRenderer?: Component;
	private mode: PreviewMode | null = null;

	constructor(
		app: App,
		private readonly plugin: GlintPublishPlugin,
		private readonly repo: RepoSettings,
		items: readonly DiffItem[],
		private readonly options: PreviewOptions = {},
	) {
		super(app);
		this.index = options.start ?? 0;
		this.entries = items.map(item => ({ item, state: "idle", diff: null, localBytes: null, remoteBytes: null, error: "" }));
	}

	get isOverlay(): boolean { return true; }
	get startsFresh(): boolean { return true; }

	onOpen(): void {
		this.modalEl.addClass("glint-preview-modal");
		this.titleEl.setText("Preview");
		if (this.view) {
			const back = createIconButton(this.titleEl, "arrow-left", this.options.review ? "Back to review" : "Back to selection");
			this.titleEl.prepend(back);
			back.onclick = () => this.close();
		}
		this.show(this.index);
	}

	onClose(): void {
		this.destroyed = true;
		this.releasePreview();
		this.contentEl.empty();
	}

	private show(index: number): void {
		const entry = this.entries[index];
		if (!entry) return;
		this.index = index;
		if (entry.state === "idle") void this.loadEntry(entry);
		this.render();
	}

	private releasePreview(): void {
		this.previewRenderer?.unload();
		this.previewRenderer = undefined;
		for (const url of this.objectUrls) URL.revokeObjectURL(url);
		this.objectUrls = [];
	}

	private async loadEntry(entry: ReviewEntry): Promise<void> {
		entry.state = "loading";
		const { item } = entry;
		try {
			if (!isRemovalBucket(item.bucket)) {
				const bytes = this.options.readConfiguration?.(item.path) ?? await readLocal(this.app.vault, item.path);
				if (this.options.review && await gitBlobSha(bytes) !== item.blobSha) {
					throw new Error("This file changed after selection. Reload the comparison before publishing.");
				}
				entry.localBytes = bytes;
			}
			if (item.remoteSha) {
				const blob = await this.plugin.api.getBlob(this.repo.owner, this.repo.name, item.remoteSha);
				entry.remoteBytes = base64ToBytes(blob.content);
			}
			if (this.isText(entry) && entry.remoteBytes && entry.localBytes) {
				entry.diff = buildTextDiff(bytesToText(entry.remoteBytes), bytesToText(entry.localBytes));
			}
			entry.state = "ready";
		} catch (error) {
			this.plugin.log.error("preview failed", error);
			entry.state = "error";
			entry.error = error instanceof Error ? error.message : String(error);
		}
		if (!this.destroyed && this.entries[this.index] === entry) this.render();
	}

	private isText(entry: ReviewEntry): boolean {
		if (isImagePath(entry.item.path)) return false;
		const local = entry.localBytes;
		const remote = entry.remoteBytes;
		if (local && looksBinary(local)) return false;
		if (remote && looksBinary(remote)) return false;
		return true;
	}

	private render(): void {
		const el = this.contentEl;
		const entry = this.entries[this.index];
		const focusedStep = el.querySelector(".glint-preview-steps button:focus")?.textContent;
		el.empty();
		this.releasePreview();
		if (!entry) return;
		const card = el.createDiv({ cls: "glint-preview-card" });
		this.renderHead(card, entry);
		this.renderContent(card, entry);
		if (!this.options.review) this.renderActions(el, entry.item);
		else if (this.entries.length > 1) this.renderSteps(el, focusedStep);
	}

	private renderHead(card: HTMLElement, entry: ReviewEntry): void {
		const { item, diff, localBytes, remoteBytes } = entry;
		const head = card.createDiv({ cls: "glint-preview-head" });
		setIcon(head.createSpan({ cls: "glint-file-icon" }), fileIcon(item));
		const label = head.createDiv({ cls: "glint-file-label" });
		label.createSpan({ cls: "glint-row-name", text: baseName(item.path) });
		const folder = parentFolder(item.path);
		if (folder) label.createSpan({ cls: "glint-row-path", text: folder });
		if (this.options.review && isRemovalBucket(item.bucket)) createBadge(head, "Remove", "deleted");
		else if (!localBytes && remoteBytes) createBadge(head, "Live", "unchanged");
		const stats = head.createSpan({ cls: "glint-preview-stats" });
		if (entry.state === "loading") stats.setText("Loading…");
		else if (entry.state === "error") stats.setText("Cannot load");
		else if (diff) {
			if (diff.added > 0) stats.createSpan({ cls: "is-added", text: `+${diff.added}` });
			if (diff.removed > 0) stats.createSpan({ cls: "is-removed", text: `−${diff.removed}` });
			if (diff.added === 0 && diff.removed === 0) stats.setText("Identical");
		} else if (localBytes && remoteBytes) {
			stats.setText(`Local ${formatBytes(localBytes.byteLength)} · Live ${formatBytes(remoteBytes.byteLength)}`);
		} else stats.setText(formatBytes((localBytes ?? remoteBytes)?.byteLength ?? 0));
	}

	private renderContent(card: HTMLElement, entry: ReviewEntry): void {
		const { item } = entry;
		if (entry.state === "error") {
			card.createEl("p", { cls: "glint-error", text: entry.error });
			return;
		}
		if (entry.state !== "ready") {
			card.createEl("p", { cls: "glint-muted", text: item.remoteSha ? "Reading the live version…" : "Reading the file…" });
			return;
		}
		if (!this.options.review && item.bucket === "deleted" && !this.app.vault.getFileByPath(item.path)) {
			card.createEl("p", {
				cls: "glint-callout is-warning",
				text: "The local file is missing. This is the live version; use it to restore the file.",
			});
		}
		if (isImagePath(item.path)) {
			this.renderImages(card, entry);
			return;
		}
		if (!this.isText(entry)) {
			card.createEl("p", { cls: "glint-callout is-warning", text: "This file is binary, so only its size is shown." });
			return;
		}
		const bytes = entry.localBytes ?? entry.remoteBytes;
		if (bytes) this.renderText(card, entry, bytesToText(bytes));
	}

	private renderText(card: HTMLElement, entry: ReviewEntry, text: string): void {
		const modes: PreviewMode[] = ["Source"];
		if (isMarkdownPath(entry.item.path)) modes.unshift("Read");
		if (entry.diff) modes.push("Changes");
		const current = this.mode ?? (entry.diff?.rows.length ? "Changes" : modes[0]);
		if (modes.length > 1) {
			const controls = card.createDiv({ cls: "glint-preview-modes", attr: { role: "group", "aria-label": "File display" } });
			for (const mode of modes) {
				const button = createButton(controls, mode);
				button.setAttribute("aria-pressed", String(mode === current));
				button.onclick = () => {
					if (mode === current) return;
					this.mode = mode;
					this.render();
					this.contentEl.querySelector<HTMLElement>(".glint-preview-modes [aria-pressed=true]")?.focus();
				};
			}
		}
		if (current === "Changes") return this.renderDiff(card, entry);
		if (current === "Source") {
			card.createEl("pre", { cls: "glint-note-preview", text });
			return;
		}
		const body = text.slice(getFrontMatterInfo(text).contentStart).trim();
		const content = card.createDiv({ cls: "glint-note-reading markdown-rendered" });
		if (!body) {
			content.setText("No note body. Switch to source mode to see file properties.");
			return;
		}
		const renderer = this.previewRenderer = new Component();
		renderer.load();
		void MarkdownRenderer.render(this.app, body, content, entry.item.path, renderer).catch(() => {
			if (this.previewRenderer === renderer) content.setText("Preview unavailable. Switch to source mode to read the note.");
		});
	}

	private renderDiff(card: HTMLElement, entry: ReviewEntry): void {
		const diff = entry.diff;
		if (!diff) return;
		if (diff.rows.length === 0) {
			card.createEl("p", { cls: "glint-muted", text: "The local and live versions are identical." });
			return;
		}
		const box = card.createDiv({ cls: "glint-diff" });
		for (const row of diff.rows) {
			const line = box.createDiv({
				cls: `glint-diff-line is-${row.kind === "context" ? "context" : row.kind}`,
			});
			line.createSpan({
				cls: "glint-diff-number",
				text: row.oldLine === null ? "" : String(row.oldLine),
			});
			line.createSpan({
				cls: "glint-diff-number",
				text: row.newLine === null ? "" : String(row.newLine),
			});
			line.createSpan({
				cls: "glint-diff-sign",
				text: row.kind === "added" ? "+" : row.kind === "removed" ? "−" : " ",
			});
			line.createSpan({ cls: "glint-diff-text", text: row.text || " " });
		}
		if (diff.truncated) {
			card.createEl("p", {
				cls: "glint-muted glint-hint",
				text: "The diff is long, so it stops here. Open the file to read the rest.",
			});
		}
	}

	private renderImages(card: HTMLElement, entry: ReviewEntry): void {
		const grid = card.createDiv({ cls: "glint-compare-images" });
		const show = (title: string, bytes: Uint8Array | null, alt: string) => {
			if (!bytes) return;
			const image = grid.createDiv({ cls: "glint-compare-image" });
			image.createEl("h4", { text: title });
			image.createEl("img", { attr: { src: this.objectUrl(bytes, entry.item.path), alt } });
		};
		show("Local", entry.localBytes, "Local version");
		show("Live on GitHub", entry.remoteBytes, "Live version");
	}

	private renderSteps(el: HTMLElement, focused?: string | null): void {
		const footer = el.createDiv({ cls: "glint-review-footer glint-preview-steps" });
		const step = (label: string, index: number) => {
			const button = createButton(footer, label);
			button.disabled = !this.entries[index];
			button.onclick = () => this.show(index);
			return button;
		};
		const previous = step("Previous", this.index - 1);
		footer.createSpan({ cls: "glint-muted", text: `${this.index + 1} of ${this.entries.length}`, attr: { role: "status" } });
		const next = step("Next", this.index + 1);
		// Every step redraws the footer, so keep keyboard focus on a button that still works.
		if (focused) (next.disabled || (focused === "Previous" && !previous.disabled) ? previous : next).focus();
	}

	private renderActions(el: HTMLElement, item: DiffItem): void {
		if (assets.has(item.path) || this.options.readConfiguration?.(item.path)) return;
		const hasLocal = Boolean(this.app.vault.getFileByPath(item.path));
		const liveUrl = item.remoteSha ? this.plugin.publishUrlFor(item.path) : null;
		const canRestore = Boolean(item.remoteSha) && item.bucket !== "unchanged";
		if (!hasLocal && !liveUrl && !canRestore) return;
		const footer = el.createDiv({ cls: "glint-review-footer" });
		if (canRestore) {
			const useLive = createButton(footer, "Use live version", { warning: true });
			useLive.onclick = () => {
				this.close();
				void this.plugin.confirmUseLiveVersion(item);
			};
		}
		if (liveUrl) createButton(footer, "Open site", { icon: "external-link" }).onclick = () => openExternal(liveUrl);
		if (hasLocal) {
			createButton(footer, "Open file").onclick = () => {
				void this.app.workspace.openLinkText(item.path, "", Boolean(this.view));
				if (this.view) return;
				this.close();
				this.options.onOpenFile?.();
			};
		}
	}

	private objectUrl(bytes: Uint8Array, path: string): string {
		const blob = new Blob([new Uint8Array(bytes)], { type: mimeTypeFor(path) });
		const url = URL.createObjectURL(blob);
		this.objectUrls.push(url);
		return url;
	}
}

export function fileIcon(item: DiffItem): string {
	if (/\.(css|js)$/i.test(item.path)) return "file-code";
	if (item.kind === "attachment") return "paperclip";
	if (item.path.endsWith(".canvas")) return "layout-dashboard";
	if (item.path.endsWith(".base")) return "table";
	return "file-text";
}
