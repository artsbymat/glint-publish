import { assets, readLocal } from "../site/Customization";
import { isRemovalBucket, publishPlan } from "../publish/PublishPlan";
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
type ReviewState = "idle" | "loading" | "ready" | "error";

interface ReviewEntry {
	item: DiffItem;
	state: ReviewState;
	diff: TextDiff | null;
	localBytes: Uint8Array | null;
	remoteBytes: Uint8Array | null;
	error: string;
}

const BUCKET_LABELS: Record<string, string> = {
	changed: "Changed",
	new: "New",
	deleted: "Remove from site",
	unchanged: "Remove from site",
};

const PAGE_SIZE = 100;
const LOAD_CONCURRENCY = 3;

export class PublishReviewModal extends PublishScreen {
	private entries: ReviewEntry[] = [];
	private objectUrls: string[] = [];
	private expanded = new Set<string>();
	private destroyed = false;
	private page = 1;
	private loading = 0;
	private previewRenderer?: Component;
	private mode: PreviewMode | null = null;

	constructor(
		app: App,
		private readonly plugin: GlintPublishPlugin,
		private readonly repo: RepoSettings,
		private readonly items: DiffItem[],
		private readonly onPublish?: () => Promise<void>,
		private readonly homepage: ReadonlySet<string> = new Set(),
		private readonly onOpenFile?: () => void,
	) {
		super(app);
	}

	/** Without a publish action this screen only previews a file. */
	get isOverlay(): boolean { return !this.onPublish; }
	get startsFresh(): boolean { return !this.onPublish; }

	onOpen(): void {
		this.modalEl.addClass("glint-review-modal");
		this.titleEl.setText(this.onPublish ? "Review before publishing" : "Preview");
		if (this.view) {
			const back = createIconButton(this.titleEl, "arrow-left", "Back to selection");
			this.titleEl.prepend(back);
			back.onclick = () => this.close();
		}
		if (!this.onPublish) {
			this.modalEl.addClass("glint-preview-modal");
			for (const item of this.items) this.expanded.add(item.path);
		}
		this.entries = this.items.map((item) => ({
			item,
			state: "idle",
			diff: null,
			localBytes: null,
			remoteBytes: null,
			error: "",
		}));
		this.render();
	}

	onClose(): void {
		this.destroyed = true;
		this.previewRenderer?.unload();
		this.previewRenderer = undefined;
		for (const url of this.objectUrls) URL.revokeObjectURL(url);
		this.objectUrls = [];
		this.contentEl.empty();
	}

	private async loadEntry(entry: ReviewEntry): Promise<void> {
		if (entry.state !== "idle") return;
		entry.state = "loading";
		this.renderHead(entry);
		const repo = this.repo;
		this.loading += 1;
		try {
			if (entry.item.bucket === "new" || entry.item.bucket === "changed") {
				const bytes = await readLocal(this.app.vault, entry.item.path);
				if (this.onPublish && await gitBlobSha(bytes) !== entry.item.blobSha) {
					throw new Error("This file changed after selection. Reload the comparison before publishing.");
				}
				entry.localBytes = bytes;
			}
			if (entry.item.remoteSha) {
				const blob = await this.plugin.api.getBlob(repo.owner, repo.name, entry.item.remoteSha);
				entry.remoteBytes = base64ToBytes(blob.content);
			}
			if (this.isText(entry) && (this.onPublish || (entry.remoteBytes && entry.localBytes))) {
				entry.diff = buildTextDiff(
					entry.remoteBytes ? bytesToText(entry.remoteBytes) : "",
					entry.localBytes ? bytesToText(entry.localBytes) : "",
				);
			}
			entry.state = "ready";
		} catch (error) {
			entry.state = "error";
			entry.error = error instanceof Error ? error.message : String(error);
		} finally {
			this.loading = Math.max(0, this.loading - 1);
		}
		if (!this.destroyed) this.render();
	}

	private isText(entry: ReviewEntry): boolean {
		if (isImagePath(entry.item.path)) return false;
		const local = entry.localBytes;
		const remote = entry.remoteBytes;
		if (local && looksBinary(local)) return false;
		if (remote && looksBinary(remote)) return false;
		return true;
	}

	private get added(): number {
		return this.entries.reduce((sum, entry) => sum + (entry.diff?.added ?? 0), 0);
	}

	private get removed(): number {
		return this.entries.reduce((sum, entry) => sum + (entry.diff?.removed ?? 0), 0);
	}

	private render(): void {
		const el = this.contentEl;
		const scroll = el.querySelector(".glint-review-list")?.scrollTop ?? 0;
		el.empty();
		this.previewRenderer?.unload();
		this.previewRenderer = undefined;
		for (const url of this.objectUrls) URL.revokeObjectURL(url);
		this.objectUrls = [];
		if (this.onPublish) this.renderSummary(el);

		if (this.items.length > 1) this.renderExpand(el);

		const list = el.createDiv({ cls: "glint-review-list" });
		const visible = this.entries;
		let previousGroup = "";
		const limit = Math.min(visible.length, this.page * PAGE_SIZE);
		for (let index = 0; index < limit; index += 1) {
			const entry = visible[index];
			if (!entry) continue;
			if (this.onPublish) {
				const group = this.homepage.has(entry.item.path) ? "Homepage changes"
					: isRemovalBucket(entry.item.bucket) ? "Remove from site" : "Uploads";
				if (group !== previousGroup) {
					list.createEl("h4", { cls: "glint-review-group", text: group });
					if (group === "Homepage changes") list.createDiv({ cls: "glint-muted", text: "These changes switch the site homepage together." });
					previousGroup = group;
				}
			}
			this.renderEntry(list, entry);
		}
		if (visible.length > limit) {
			const more = list.createDiv({ cls: "glint-review-more" });
			const button = createButton(
				more,
				`Show ${Math.min(PAGE_SIZE, visible.length - limit)} more of ${visible.length - limit}`,
			);
			button.addEventListener("click", () => {
				this.page += 1;
				this.render();
			});
		}

		list.scrollTop = scroll;
		if (this.onPublish) this.renderFooter(el);
		else for (const item of this.items) this.renderPreviewActions(el, item);
		this.loadExpanded();
	}

	private renderExpand(el: HTMLElement): void {
		const all = this.entries.every(entry => this.expanded.has(entry.item.path));
		const text = all ? "Collapse all" : "Expand all";
		const icon = all ? "chevrons-down-up" : "chevrons-up-down";
		const expandAll = this.view
			? createIconButton(el.querySelector<HTMLElement>(".glint-review-summary") ?? el, icon, text)
			: createButton(el.createDiv({ cls: "glint-review-toolbar" }), text, { icon });
		expandAll.addEventListener("click", () => {
			for (const entry of this.entries) {
				if (all) this.expanded.delete(entry.item.path);
				else this.expanded.add(entry.item.path);
			}
			this.render();
		});
	}

	private loadExpanded(): void {
		const queue = this.entries.filter(
			(entry) => this.expanded.has(entry.item.path) && entry.state === "idle",
		);
		while (this.loading < LOAD_CONCURRENCY && queue.length > 0) {
			const entry = queue.shift();
			if (entry) void this.loadEntry(entry);
		}
	}

	private renderSummary(el: HTMLElement): void {
		const summary = el.createDiv({ cls: "glint-review-summary" });
		const plan = publishPlan(this.items);
		summary.createDiv({
			cls: "glint-review-title",
			text: `${this.repo.owner}/${this.repo.name} · ${this.repo.branch} · ${this.repo.contentFolder}/`,
		});
		summary.createDiv({ cls: "glint-muted", text: plan.summary });
		for (const item of this.items) {
			const target = assets.get(item.path);
			if (!target) continue;
			const action = isRemovalBucket(item.bucket) ? "Remove" : item.remoteSha ? "Replace existing" : "Add";
			summary.createDiv({ text: action + " " + target });
			if (item.path === "glint.js" && !isRemovalBucket(item.bucket)) {
				summary.createDiv({ cls: "glint-muted", text: "This script will run in visitors’ browsers. Review it before publishing." });
			}
		}
		if (plan.removals) {
			summary.createDiv({
				cls: "glint-muted",
				text: "Selected removals delete files from the branch. Local files stay in your vault.",
			});
		}
		if (this.view) return;
		const lines = summary.createDiv({ cls: "glint-review-counts" });
		if (this.added > 0) lines.createSpan({ cls: "is-added", text: `+${this.added}` });
		if (this.removed > 0) lines.createSpan({ cls: "is-removed", text: `−${this.removed}` });
		lines.createSpan({
			cls: "glint-muted",
			text:
				this.added + this.removed === 0
					? "open a file to see its diff"
					: "lines in the files opened so far",
		});
	}

	private renderHead(entry: ReviewEntry): void {
		const head = this.contentEl.querySelector<HTMLElement>(
			`[data-review-path="${CSS.escape(entry.item.path)}"]`,
		);
		const stats = head?.querySelector<HTMLElement>(".glint-review-stats");
		if (stats) stats.setText(entry.state === "loading" ? "Loading…" : "Cannot load");
	}

	private renderEntry(list: HTMLElement, entry: ReviewEntry): void {
		const { item } = entry;
		const open = this.expanded.has(item.path);
		const card = list.createDiv({ cls: "glint-review-entry" });
		const head = card.createDiv({
			cls: "glint-review-head",
			attr: {
				...(this.onPublish ? { role: "button", tabindex: "0", "aria-expanded": String(open) } : {}),
				"data-review-path": item.path,
			},
		});
		if (this.onPublish) setIcon(head.createSpan({ cls: "glint-review-caret" }), open ? "chevron-down" : "chevron-right");
		setIcon(head.createSpan({ cls: "glint-file-icon" }), fileIcon(item));
		const label = head.createDiv({ cls: "glint-file-label" });
		label.createSpan({ cls: "glint-row-name", text: baseName(item.path) });
		const folder = parentFolder(item.path);
		if (folder) label.createSpan({ cls: "glint-row-path", text: folder });
		if (!this.onPublish && !entry.localBytes && entry.remoteBytes) createBadge(head, "Live", "unchanged");
		else if (this.onPublish && (!this.view || !entry.diff || isRemovalBucket(item.bucket))) {
			createBadge(head, BUCKET_LABELS[item.bucket] ?? item.bucket, item.bucket);
		}
		const stats = head.createSpan({ cls: "glint-review-stats" });
		if (entry.state === "loading") stats.setText("Loading…");
		else if (entry.state === "error") stats.setText("Cannot load");
		else if (entry.state === "idle" && !this.view) stats.setText("Open to compare");
		else if (entry.diff) {
			if (entry.diff.added > 0) stats.createSpan({ cls: "is-added", text: `+${entry.diff.added}` });
			if (entry.diff.removed > 0)
				stats.createSpan({ cls: "is-removed", text: `−${entry.diff.removed}` });
			if (entry.diff.added === 0 && entry.diff.removed === 0) stats.setText("Identical");
		} else if (!this.onPublish && entry.localBytes && entry.remoteBytes) {
			stats.setText(`Local ${formatBytes(entry.localBytes.byteLength)} · Live ${formatBytes(entry.remoteBytes.byteLength)}`);
		} else if (entry.localBytes || entry.remoteBytes) {
			const size = entry.localBytes?.byteLength ?? entry.remoteBytes?.byteLength ?? 0;
			stats.setText(formatBytes(size));
		}

		if (this.onPublish) {
			const toggle = (): void => {
				if (open) this.expanded.delete(item.path);
				else this.expanded.add(item.path);
				this.render();
			};
			head.addEventListener("click", toggle);
			head.addEventListener("keydown", (event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					toggle();
				}
			});
		}
		if (!open) return;

		if (entry.state === "error") {
			card.createEl("p", { cls: "glint-error", text: entry.error });
			return;
		}
		if (entry.state === "idle" || entry.state === "loading") {
			card.createEl("p", { cls: "glint-muted", text: item.remoteSha ? "Reading the live version…" : "Reading the file…" });
			return;
		}
		if (!this.onPublish && item.bucket === "deleted" && !this.app.vault.getFileByPath(item.path)) {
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
			card.createEl("p", {
				cls: "glint-callout is-warning",
				text: "This file is binary, so only its size is shown.",
			});
			return;
		}
		const preview = entry.localBytes ?? entry.remoteBytes;
		if (!this.onPublish && preview) {
			this.renderText(card, entry, bytesToText(preview));
			return;
		}
		this.renderDiff(card, entry);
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
		if (this.onPublish || entry.localBytes) {
			const local = grid.createDiv({ cls: "glint-compare-image" });
			local.createEl("h4", { text: "Local" });
			if (entry.localBytes) {
				local.createEl("img", {
					attr: { src: this.objectUrl(entry.localBytes, entry.item.path), alt: "Local version" },
				});
			} else {
				local.createEl("p", { cls: "glint-muted", text: "Removed from the site only. Local files stay in your vault." });
			}
		}
		if (!this.onPublish && !entry.remoteBytes) return;
		const live = grid.createDiv({ cls: "glint-compare-image" });
		live.createEl("h4", { text: "Live on GitHub" });
		if (entry.remoteBytes) {
			live.createEl("img", {
				attr: { src: this.objectUrl(entry.remoteBytes, entry.item.path), alt: "Live version" },
			});
		} else {
			live.createEl("p", { cls: "glint-muted", text: "Not live yet" });
		}
	}

	private renderPreviewActions(el: HTMLElement, item: DiffItem): void {
		if (assets.has(item.path)) return;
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
		if (liveUrl) createButton(footer, "Open live site").onclick = () => openExternal(liveUrl);
		if (hasLocal) {
			createButton(footer, "Open file").onclick = () => {
				void this.app.workspace.openLinkText(item.path, "", Boolean(this.view));
				if (this.view) return;
				this.close();
				this.onOpenFile?.();
			};
		}
	}

	private renderFooter(el: HTMLElement): void {
		const footer = el.createDiv({ cls: "glint-review-footer" });
		if (!this.view) {
			footer.createSpan({ cls: "glint-muted glint-footer-note", text: "Nothing is uploaded until you publish." });
			createButton(footer, "Back to selection").onclick = () => this.close();
		}
		const plan = publishPlan(this.items);
		const publish = createButton(footer, plan.action, { cta: !plan.removals, warning: Boolean(plan.removals) });
		publish.onclick = () => {
			this.close();
			void this.onPublish?.();
		};
	}

	private objectUrl(bytes: Uint8Array, path: string): string {
		const blob = new Blob([new Uint8Array(bytes)], { type: mimeTypeFor(path) });
		const url = URL.createObjectURL(blob);
		this.objectUrls.push(url);
		return url;
	}
}

function fileIcon(item: DiffItem): string {
	if (item.kind === "attachment") return "paperclip";
	if (item.path.endsWith(".canvas")) return "layout-dashboard";
	if (item.path.endsWith(".base")) return "table";
	return "file-text";
}
