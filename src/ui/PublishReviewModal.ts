import { assets } from "../site/Customization";
import { isRemovalBucket, publishPlan } from "../publish/PublishPlan";
import { PublishScreen } from "./PublishView";
import { App, setIcon } from "obsidian";
import type GlintPublishPlugin from "../main";
import type { RepoSettings } from "../settings";
import { DiffItem } from "../publish/DiffEngine";
import { baseName, parentFolder } from "../utils/paths";
import { createButton, createIconButton, openExternal } from "./kit";
import { PreviewModal, fileIcon } from "./PreviewModal";

const PAGE_SIZE = 100;

interface ReviewGroup {
	title: string;
	note?: string;
	items: DiffItem[];
}

export class PublishReviewModal extends PublishScreen {
	private readonly groups: ReviewGroup[];
	/** Every file in the order shown, so the preview steps through the same list. */
	private readonly ordered: DiffItem[];

	constructor(
		app: App,
		private readonly plugin: GlintPublishPlugin,
		private readonly repo: RepoSettings,
		private readonly items: DiffItem[],
		private readonly onPublish: () => Promise<void>,
		homepage: ReadonlySet<string> = new Set(),
		private readonly readConfiguration?: (path: string) => Uint8Array | undefined,
		private readonly onDismiss?: () => void,
	) {
		super(app);
		const rest = items.filter(item => !homepage.has(item.path));
		this.groups = [
			{ title: "Homepage", note: "Published together", items: items.filter(item => homepage.has(item.path)) },
			{ title: "Remove", note: "Stays in your vault", items: rest.filter(item => isRemovalBucket(item.bucket)) },
			{ title: "Changed", items: rest.filter(item => item.bucket === "changed") },
			{ title: "New", items: rest.filter(item => item.bucket === "new") },
		].filter(group => group.items.length);
		this.ordered = this.groups.flatMap(group => group.items);
	}

	onOpen(): void {
		this.modalEl.addClass("glint-review-modal");
		this.titleEl.setText("Review");
		if (this.view) {
			const back = createIconButton(this.titleEl, "arrow-left", "Back to selection");
			this.titleEl.prepend(back);
			back.onclick = () => this.close();
		}
		const el = this.contentEl;
		this.renderTarget(el);
		if (this.items.some(item => item.path === "glint.js" && !isRemovalBucket(item.bucket))) {
			el.createDiv({ cls: "glint-callout is-warning", text: "glint.js runs in visitors’ browsers. Check it first." });
		}
		const list = el.createDiv({ cls: "glint-review-list" });
		let start = 0;
		for (const group of this.groups) {
			this.renderGroup(list, group, start);
			start += group.items.length;
		}
		this.renderFooter(el);
	}

	onClose(): void {
		this.onDismiss?.();
		this.contentEl.empty();
	}

	private renderTarget(el: HTMLElement): void {
		const target = el.createDiv({ cls: "glint-review-target" });
		const site = this.plugin.getSiteUrl();
		if (site) {
			const link = target.createEl("a", { cls: "glint-link", text: site.replace(/^https?:\/\//, ""), href: site });
			link.onclick = event => {
				event.preventDefault();
				openExternal(site);
			};
			return;
		}
		const { owner, name, branch, contentFolder } = this.repo;
		target.createDiv({ text: `${owner}/${name} · ${branch} · ${contentFolder}/` });
	}

	private renderGroup(list: HTMLElement, group: ReviewGroup, start: number): void {
		const section = list.createDiv({ cls: "glint-section" });
		const header = section.createDiv({ cls: "glint-section-header glint-review-group" });
		header.createSpan({ cls: "glint-section-title", text: group.title, attr: { role: "heading", "aria-level": "3" } });
		if (group.note) header.createSpan({ cls: "glint-review-note", text: group.note });
		header.createSpan({ cls: "glint-section-count", text: String(group.items.length) });
		this.renderRows(section, group.items, start, 0);
	}

	private renderRows(section: HTMLElement, items: DiffItem[], start: number, from: number): void {
		const end = from + PAGE_SIZE;
		items.slice(from, end).forEach((item, index) => this.renderRow(section, item, start + from + index));
		const remaining = items.length - end;
		if (remaining <= 0) return;
		const more = section.createDiv({ cls: "glint-tree-more" });
		const label = remaining > PAGE_SIZE ? `Show ${PAGE_SIZE} more of ${remaining}` : `Show ${remaining} more`;
		createButton(more, label).onclick = () => {
			more.remove();
			this.renderRows(section, items, start, end);
		};
	}

	private renderRow(section: HTMLElement, item: DiffItem, position: number): void {
		const row = section.createDiv({ cls: "glint-review-row", attr: { role: "button", tabindex: "0" } });
		setIcon(row.createSpan({ cls: "glint-file-icon" }), fileIcon(item));
		const label = row.createDiv({ cls: "glint-file-label" });
		label.createSpan({ cls: "glint-row-name", text: baseName(item.path) });
		const target = assets.get(item.path);
		const detail = this.readConfiguration?.(item.path) ? item.reason : target ? `→ ${target}` : parentFolder(item.path);
		if (detail) label.createSpan({ cls: "glint-row-path", text: detail });
		setIcon(row.createSpan({ cls: "glint-section-caret" }), "chevron-right");
		const open = () => new PreviewModal(this.app, this.plugin, this.repo, this.ordered, { review: true, start: position, readConfiguration: this.readConfiguration }).open(this.view);
		row.onclick = open;
		row.onkeydown = event => {
			if (event.key !== "Enter" && event.key !== " ") return;
			event.preventDefault();
			open();
		};
	}

	private renderFooter(el: HTMLElement): void {
		const footer = el.createDiv({ cls: "glint-review-footer" });
		if (!this.view) createButton(footer, "Back").onclick = () => this.close();
		const plan = publishPlan(this.items);
		const removalsOnly = plan.removals === this.items.length;
		const publish = createButton(footer, plan.action, { cta: !removalsOnly, warning: removalsOnly });
		publish.onclick = () => {
			this.close();
			void this.onPublish();
		};
	}
}
