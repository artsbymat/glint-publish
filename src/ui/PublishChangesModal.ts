import { assets, assetKey, destination, icon as siteIcon, readLocal, validateIcon } from "../site/Customization";
import { PublishFileTree, FolderNode, buildTree, tallyTree, collectPaths, updateCheckbox } from "./PublishFileTree";
import { PublishSelection } from "../publish/PublishSelection";
import { homepageChanges, pendingHomepageUploads } from "../publish/HomepageChanges";
import { isRemovalBucket } from "../publish/PublishPlan";
import { PublishScreen } from "./PublishView";
import { inspectNote } from "../site/Homepage";
import { homeStatus } from "./StartHere";
import { App, ConfirmationModal, Menu, Notice, TFile, debounce, setIcon, setTooltip } from "obsidian";
import type GlintPublishPlugin from "../main";
import { CONFIG_PATH, DEFAULT_COMMIT_MESSAGE, WORKFLOW_PATH } from "../constants";
import { gitBlobSha } from "../publish/BlobHash";
import { siteKey, type RepoSettings } from "../settings";
import { buildPhaseLabel, BuildState } from "../publish/BuildStatus";
import {
	Bucket,
	DiffBudget,
	DiffItem,
	classifyFiles,
	defaultSelection,
	bucketTotal,
	findItem,
	hasPath,
} from "../publish/DiffEngine";
import { extractLinkTargets } from "../publish/LinkResolver";
import { commitFiles } from "../publish/Publisher";
import { readConfigValues } from "../site/GlintProject";
import { fetchRemoteContent, RemoteContent } from "../site/RemoteTree";
import { baseName, isMarkdownPath } from "../utils/paths";
import { FilterModal } from "./FilterModal";
import { fileIcon, PreviewModal } from "./PreviewModal";
import { PublishReviewModal } from "./PublishReviewModal";
import { DebugLogModal } from "./DebugLogModal";
import { createButton, createIconButton, checkboxButton, openExternal, progressBar } from "./kit";

type Phase = "loading" | "review" | "publishing" | "build" | "done" | "error" | "conflict" | "empty";

interface SectionSpec {
	custom?: boolean;
	bucket: Bucket;
	title: string;
}

const SECTIONS: SectionSpec[] = [
	{ bucket: "changed", title: "Changed" },
	{ bucket: "new", title: "New" },
	{ bucket: "deleted", title: "Missing or excluded locally" },
	{ bucket: "unchanged", title: "Live files" },
];

interface SectionHandle {
	spec: SectionSpec;
	checkbox?: HTMLButtonElement;
	matched: DiffItem[];
	root: FolderNode;
	tree: HTMLElement;
	caret: HTMLElement;
	countEl: HTMLElement;
	folderEls: Map<string, { node: FolderNode; checkbox: HTMLButtonElement; countEl: HTMLElement }>;
	fileEls: Map<string, { checkbox: HTMLButtonElement; reason: HTMLElement; item: DiffItem }>;
}

const FILE_PAGE = 100;
const CONFIRM_SELECTION = 100;

class ReviewConflict extends Error {}

export class PublishChangesModal extends PublishScreen {
	private phase: Phase = "loading";
	private budget: DiffBudget | null = null;
	private remote: RemoteContent | null = null;
	private configChanges?: Awaited<ReturnType<GlintPublishPlugin["siteSettings"]["prepareChanges"]>>;
	private readConfiguration = (path: string) => path === CONFIG_PATH ? this.configChanges?.upserts[0]?.bytes : undefined;
	private selection = new PublishSelection();
	private get selected() { return this.selection.paths; }
	private resolvingLinks = 0;
	private reviewOpen = false;
	private noteWrites = Promise.resolve();
	private reviewKey = "";
	private reviewedRepo: RepoSettings | null = null;
	private restoreSelection: { items: readonly DiffItem[]; manual: ReadonlySet<string> } | null = null;
	private changedSinceReview = new Set<string>();
	private readonly tree = new PublishFileTree();
	private error = "";
	private loadingText = "Reading the live site…";
	private loadRatio = 0;
	/** Set once a publish starts, so the status screen knows which step it reached. */
	private uploads: { done: number; total: number } | null = null;
	private customCollapsed = false;
	private sectionEls: SectionHandle[] = [];
	private readonly pendingFiles = new WeakMap<Element, () => void>();
	private filesObserver: IntersectionObserver | null = null;
	private selectedToggleEl: HTMLButtonElement | null = null;
	private publishButtonEl: HTMLButtonElement | null = null;
	private commitSha = "";
	private committedRepo: RepoSettings | null = null;
	private buildState: BuildState | null = null;
	private unsubscribeBuild: (() => void) | null = null;
	private quickPath: string | null = null;
	private destroyed = false;
	private bodyScrollTop = 0;
	private repoMissing = false;

	constructor(
		app: App,
		private readonly plugin: GlintPublishPlugin,
		options: { quickPath?: string } = {},
	) {
		super(app);
		this.quickPath = options.quickPath ?? null;
	}

	onOpen(): void {
		this.modalEl.addClass("glint-publish-modal");
		if (this.view) this.titleEl.hide();
		else this.titleEl.setText("Publish changes");
		this.render();
		void this.loadReview();
	}

	onClose(): void {
		this.destroyed = true;
		this.unsubscribeBuild?.();
		this.unsubscribeBuild = null;
		this.filesObserver?.disconnect();
		this.filesObserver = null;
		this.contentEl.empty();
	}

	private get repoLabel(): string {
		const repo = this.reviewedRepo ?? this.plugin.settings.repo;
		return `${repo.owner}/${repo.name} · ${repo.branch}`;
	}

	get startsFresh(): boolean { return this.quickPath !== null; }

	isBusy(): boolean { return this.phase === "publishing"; }

	resume(covered: boolean): boolean {
		if (this.phase === "review" && !covered) this.refresh();
		return ["loading", "review", "build", "conflict"].includes(this.phase);
	}

	needsRefresh(): boolean {
		return (this.phase === "review" || this.phase === "empty") && (!this.plugin.isLoggedIn || this.reviewKey !== this.plugin.reviewCacheKey());
	}

	refresh(): void {
		this.plugin.invalidateReviewCache();
		this.error = "";
		void this.loadReview(true);
	}

	private async loadReview(preserve = false): Promise<void> {
		this.phase = "loading";
		this.uploads = null;
		this.repoMissing = false;
		this.plugin.log.add("review loading");
		this.loadRatio = 0;
		this.bodyScrollTop = 0;
		this.loadingText = "Reading the live site…";
		this.render();
		if (!this.plugin.isLoggedIn) {
			this.phase = "error";
			this.error = "Sign in to GitHub to publish notes.";
			this.render();
			return;
		}
		if (!this.plugin.isSiteConfigured) {
			this.phase = "error";
			this.error = "Set up a Glint site first.";
			this.render();
			return;
		}
		const repo = { ...this.plugin.settings.repo };
		const previous = preserve && this.reviewedRepo?.owner === repo.owner &&
			this.reviewedRepo.name === repo.name && this.reviewedRepo.branch === repo.branch &&
			this.reviewedRepo.contentFolder === repo.contentFolder ? this.budget : null;
		this.reviewedRepo = repo;
		const cacheKey = this.plugin.reviewCacheKey();
		this.reviewKey = cacheKey;
		const pending = this.plugin.settings.pendingSites?.[siteKey(repo)];
		this.configChanges = undefined;
		const cached = pending ? null : this.plugin.reviewCache;
		try {
			const snapshotKey = cacheKey + await assetKey(this.app.vault);
			if (cached && cached.key === snapshotKey && !this.restoreSelection &&
				(await this.branchUnchanged(cached.remote, repo))) {
				this.changedSinceReview.clear();
				this.applyBudget(cached.remote, cached.budget, new Set(cached.selected));
				const quickReview = this.quickPath ? await this.prepareQuickSelection() : false;
				if (!quickReview) await this.selectDefaultLinks();
				if (!await this.finishCurrentReview(cached.budget, cacheKey, quickReview)) return;
				if (quickReview && !this.destroyed) void this.openReview();
				return;
			}
			this.remote = await fetchRemoteContent(
				this.plugin.api,
				repo.owner,
				repo.name,
				repo.branch,
				repo.contentFolder,
				true,
			);
			this.loadingText = "Comparing local notes with the live site…";
			this.render();
			const scan = await this.plugin.scanner.scan(new Set(this.remote.files.keys()), ({ done, total }) => {
				if (this.destroyed) return;
				const ratio = total === 0 ? 1 : done / total;
				if (Math.round(ratio * 100) === Math.round(this.loadRatio * 100)) return;
				this.loadRatio = ratio;
				this.renderLoadingText();
			});
			if (pending) {
				if (this.remote.files.has(CONFIG_PATH) || scan.files.some(file => file.path === CONFIG_PATH)) {
					throw new Error(`Rename the vault file ${CONFIG_PATH} before publishing site settings.`);
				}
				this.configChanges = await this.plugin.siteSettings.prepareChanges(repo, this.remote, pending);
			}
			const budget = classifyFiles({
				local: scan.files,
				remote: this.remote.files.values(),
				referenced: scan.referenced,
			});
			const bytes = this.readConfiguration(CONFIG_PATH);
			if (bytes) {
				budget.changed.unshift({
					path: CONFIG_PATH, bucket: "changed", kind: "attachment", resolved: "candidate",
					defaultChecked: false, blobSha: await gitBlobSha(bytes), remoteSha: this.remote.config?.sha,
					reason: pending?.upgrade ? `Includes Glint ${pending.upgrade}` : pending?.themeName ? `Theme: ${pending.themeName}` : "Site settings",
				});
			}
			const defaults = defaultSelection(budget);
			for (const path of pendingHomepageUploads(budget, this.plugin.settings.pendingHome)) defaults.add(path);
			const restoring = this.restoreSelection;
			const selection = restoring ? new Set<string>() : defaults;
			this.changedSinceReview.clear();
			if (restoring) {
				for (const previous of restoring.items) {
					const current = findItem(budget, previous.path);
					if (!current) continue;
					if (current.bucket === previous.bucket && current.blobSha === previous.blobSha &&
						current.remoteSha === previous.remoteSha && current.resolved === previous.resolved) {
						selection.add(current.path);
					} else {
						this.changedSinceReview.add(current.path);
					}
				}
				this.restoreSelection = null;
			}
			const before = this.selected;
			const preserved = previous && !restoring ? this.selection.refresh(previous, budget) : null;
			this.applyBudget(this.remote, budget, selection);
			if (preserved) this.selection = preserved;
			this.collapseDefaults();
			this.plugin.reviewCache = {
				key: snapshotKey,
				remote: this.remote,
				budget,
				selected: [...defaults],
				scannedAt: Date.now(),
			};
			const quickReview = this.quickPath ? await this.prepareQuickSelection() : false;
			if (restoring) {
				for (const path of this.selected) if (!restoring.manual.has(path)) this.selection.manual.delete(path);
				await this.selectLinkedPaths([...this.selected], { existingOnly: true });
				for (const path of this.selected) {
					if (!this.selection.manual.has(path) && !this.selection.isReferenced(path)) this.selected.delete(path);
				}
			} else if (!quickReview) {
				await (preserved ? this.selectReferencedAttachments() : this.selectDefaultLinks());
			}
			if (preserved) {
				const dropped = [...before].filter(path => !this.selected.has(path));
				const added = [...this.selected].filter(path => !before.has(path));
				if (dropped.length || added.length) new Notice("Selection updated. " + dropped.length +
					" deselected, " + added.length + " added. Review the list before publishing.");
			}
			if (!await this.finishCurrentReview(budget, cacheKey, quickReview)) return;
			if (quickReview && !this.destroyed) void this.openReview();
		} catch (error) {
			const status =
				typeof error === "object" && error !== null && "status" in error
					? (error as { status: number }).status
					: 0;
			this.phase = "error";
			this.plugin.log.error("review failed", error);
			this.repoMissing = status === 404;
			this.error = this.repoMissing
				? `The repository ${this.repoLabel.split(" · ")[0]} is missing on GitHub. It may have been renamed or deleted. Open settings and log out to choose a repository again.`
				: error instanceof Error
					? error.message
					: String(error);
			this.render();
		}
	}

	private async finishCurrentReview(budget: DiffBudget, key: string, quickReview: boolean): Promise<boolean> {
		if (this.destroyed) return false;
		if (key !== this.plugin.reviewCacheKey()) {
			if (quickReview) {
				const items = [...this.selected].flatMap(path => {
					const item = findItem(budget, path);
					return item ? [item] : [];
				});
				this.restoreSelection = { items, manual: new Set(this.selection.manual) };
			}
			await this.loadReview(true);
			return false;
		}
		this.finishReview(budget);
		return true;
	}

	private finishReview(budget: DiffBudget): void {
		for (const section of SECTIONS) {
			if (budget[section.bucket].some((item) => this.changedSinceReview.has(item.path))) {
				this.tree.collapsed.delete(section.bucket);
			}
		}
		this.plugin.log.add("review ready", {
			changed: budget.changed.length, new: budget.new.length, missing: budget.deleted.length, live: budget.unchanged.length,
		});
		this.phase = SECTIONS.some(({ bucket }) => budget[bucket].length > 0) ? "review" : "empty";
		this.render();
	}

	private applyBudget(remote: RemoteContent, budget: DiffBudget, selected: Set<string>): void {
		this.remote = remote;
		this.budget = budget;
		this.selection = new PublishSelection(selected);
		this.tree.setSelectedOnly(false);
	}

	private async branchUnchanged(remote: RemoteContent, repo: { owner: string; name: string; branch: string }): Promise<boolean> {
		try {
			const ref = await this.plugin.api.getBranch(repo.owner, repo.name, repo.branch);
			return ref.commit.sha === remote.baseCommitSha;
		} catch {
			return false;
		}
	}

	private async prepareQuickSelection(): Promise<boolean> {
		const path = this.quickPath;
		this.quickPath = null;
		if (!path || !this.budget) return false;
		const item = findItem(this.budget, path);
		this.selection = new PublishSelection();
		if (!item || item.resolved === "excluded" || item.bucket === "deleted") {
			new Notice("This file is unavailable for publishing. Check its properties and your excluded folders.");
			return false;
		}
		if (item.bucket === "unchanged") {
			new Notice("This file already matches the repository. Use the file menu to remove it from the site.");
			return false;
		}
		this.selection.set(path, true);
		for (const related of pendingHomepageUploads(this.budget, this.plugin.settings.pendingHome,
			this.plugin.settings.firstPublish ? undefined : path)) {
			this.selection.set(related, true);
		}
		await this.selectReferencedAttachments();
		return true;
	}

	private async selectLinkedPaths(
		paths: readonly string[],
		options: { includeNotes?: boolean; existingOnly?: boolean } = {},
	): Promise<string[]> {
		const budget = this.budget;
		if (!budget) return [];
		const added: string[] = [];
		for (const path of paths) {
			if (!hasFileLinks(path)) continue;
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) continue;
			if (!this.isSelectedUpsert(path, budget)) continue;
			const text = await this.app.vault.cachedRead(file);
			if (this.budget !== budget || !this.isSelectedUpsert(path, budget)) continue;
			for (const target of extractFileTargets(path, text)) {
				const resolved = this.app.metadataCache.getFirstLinkpathDest(target, path);
				if (!resolved) continue;
				const item = findItem(budget, resolved.path);
				if (!item) continue;
				if (item.bucket !== "new" && item.bucket !== "changed") continue;
				if (item.resolved === "excluded") continue;
				if (!options.includeNotes && item.kind !== "attachment") continue;
				if (options.existingOnly && !this.selected.has(item.path)) continue;
				if (this.changedSinceReview.has(item.path)) continue;
				if (this.selection.link(path, item)) added.push(item.path);
			}
		}
		return added;
	}

	private isSelectedUpsert(path: string, budget: DiffBudget): boolean {
		const bucket = findItem(budget, path)?.bucket;
		return this.selected.has(path) && (bucket === "new" || bucket === "changed");
	}

	private async updateLinkedSelection(work: () => Promise<unknown>): Promise<void> {
		this.resolvingLinks += 1;
		this.refreshSelection();
		try {
			await work();
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error));
		} finally {
			this.resolvingLinks -= 1;
			this.refreshSelection();
		}
	}

	private async selectAndRevealAttachments(paths: readonly string[]): Promise<void> {
		const added = await this.selectLinkedPaths(paths);
		for (const section of SECTIONS) this.revealPaths(section.bucket, added);
	}

	private async selectReferencedAttachments(): Promise<void> {
		await this.selectLinkedPaths([...this.selected]);
	}

	/** The first publish starts with everything the homepage leads to, so the site opens complete. */
	private async selectDefaultLinks(): Promise<void> {
		if (this.plugin.settings.firstPublish) await this.selectAllLinked();
		else await this.selectReferencedAttachments();
	}

	private collapseDefaults(): void {
		if (!this.budget) return;
		this.tree.collapsed.clear();
		if (this.budget.changed.length > 0) {
			this.tree.collapsed.add("new");
			this.tree.collapsed.add("deleted");
			this.tree.collapsed.add("unchanged");
		} else {
			this.tree.collapsed.add("changed");
			if (!this.view || this.budget.new.length || this.budget.deleted.length) this.tree.collapsed.add("unchanged");
		}
	}

	private render(): void {
		const el = this.contentEl;
		const scrollTop = el.scrollTop;
		el.empty();
		el.toggleClass("glint-modal-compact", false);
		el.toggleClass("glint-scroll-status", this.phase !== "review" && this.phase !== "empty");
		if (this.phase === "loading") {
			this.renderLoading(el);
			return;
		}
		if (this.phase !== "review" && this.phase !== "empty") {
			this.renderStatus(el);
			el.scrollTop = scrollTop;
			return;
		}
		this.renderReview(el);
		el.scrollTop = scrollTop;
	}

	private renderLoading(el: HTMLElement): void {
		const wrap = el.createDiv({ cls: "glint-loading" });
		wrap.createDiv({ cls: "glint-spinner" });
		wrap.createEl("p", { text: this.loadingText });
		progressBar(wrap, this.loadRatio);
	}

	private renderLoadingText(): void {
		const spinner = this.contentEl.querySelector(".glint-spinner");
		if (!spinner) this.render();
		const track = this.contentEl.querySelector<HTMLElement>(".glint-progress-fill");
		if (track) track.style.width = `${Math.round(this.loadRatio * 100)}%`;
	}

	private renderReview(el: HTMLElement): void {
		if (this.error) el.createEl("p", { cls: "glint-callout is-warning", text: this.error });
		const budget = this.budget;
		if (!budget) return;
		const header = el.createDiv({ cls: "glint-publish-header" });
		if (this.view) {
			createIconButton(header, "arrow-left", "Close publish changes").onclick = () => this.close();
			header.createEl("strong", { cls: "glint-selection-title", text: "Publish changes" });
		}
		const details = (this.view ? el : header).createDiv({ cls: "glint-publish-target" });
		if (!this.view) details.createSpan({ text: "Publishing to " });
		const site = this.plugin.getSiteUrl();
		if (site) {
			const link = details.createEl("a", {
				text: site.replace(/^https?:\/\//, ""),
				href: site,
				cls: "glint-link",
				attr: { target: "_blank", rel: "noopener noreferrer" },
			});
			link.addEventListener("click", (event) => {
				event.preventDefault();
				openExternal(site);
			});
		}
		if (this.view && site) {
			const info = details.createDiv({ cls: "glint-muted", text: this.repoLabel });
			info.hide();
			const toggle = createIconButton(details, "chevron-down", "Repository details");
			details.append(info);
			toggle.setAttribute("aria-expanded", "false");
			toggle.onclick = () => {
				const open = !info.isShown();
				info.toggle(open);
				toggle.setAttribute("aria-expanded", String(open));
				setIcon(toggle, open ? "chevron-up" : "chevron-down");
			};
		} else if (!site) details.createSpan({ cls: "glint-muted", text: this.repoLabel });

		const headerButtons = header.createDiv({ cls: "glint-header-actions" });
		const config = this.remote?.config;
		const ignored = config ? readConfigValues(config.text)?.ignorePatterns : undefined;
		const filters = () => new FilterModal(this.app, this.plugin, () => this.refresh(), "included", ignored).open(this.view);
		const settings = () => {
			if (!this.view) this.close();
			this.plugin.openSettings();
		};
		const status = homeStatus(this.plugin);
		const home = this.homepageGroup(budget, status);
		if (home.paths.size) {
			const group = el.createDiv({ cls: "glint-home-group" });
			const first = this.plugin.settings.firstPublish;
			group.createEl("strong", { text: first ? "First publish" : "Homepage changes" });
			group.createDiv({ text: [...home.paths].join(" · ") });
			group.createDiv({ cls: "glint-muted", text: home.issue || (first
				? "Your homepage goes online with this publish. Linked files are already selected. Bases can also show notes that are not linked, so check the list."
				: "Review these files together to switch homepages. For missing files, choose Remove from site explicitly.") });
		} else if (status.warning) el.createDiv({ cls: "glint-callout is-warning", text: status.warning });
		const toolbar = el.createDiv({ cls: "glint-toolbar" });
		const search = toolbar.createEl("input", {
			cls: "glint-input glint-search",
			attr: { type: "search", placeholder: "Search files…", "aria-label": "Search files" },
		});
		search.value = this.tree.search;
		const showMatches = debounce(() => {
			const body = el.querySelector<HTMLElement>(".glint-publish-body");
			if (body && !this.destroyed) this.renderSectionList(body);
		}, 100, true);
		search.addEventListener("input", () => {
			this.tree.setSearch(search.value);
			showMatches();
		});
		const linked = () => void this.updateLinkedSelection(() => this.addLinkedFiles());
		if (this.view) {
			toolbar.toggle(Boolean(this.tree.search));
			createIconButton(headerButtons, "search", "Search files").onclick = () => {
				if (toolbar.isShown()) {
					search.value = "";
					search.dispatchEvent(new Event("input"));
					toolbar.hide();
				} else {
					toolbar.show();
					search.focus();
				}
			};
			createIconButton(headerButtons, "ellipsis", "Publish options").onclick = event => {
				const menu = new Menu();
				const action = (label: string, icon: string, run: () => void) =>
					menu.addItem(entry => entry.setTitle(label).setIcon(icon).onClick(run));
				action("Add linked files", "link", linked);
				action("Folders", "sliders-horizontal", filters);
				action("Settings", "settings", settings);
				action("Refresh", "refresh-cw", () => this.refresh());
				menu.showAtMouseEvent(event);
			};
		} else {
			createIconButton(headerButtons, "sliders-horizontal", "Folders").onclick = filters;
			createIconButton(headerButtons, "settings", "Site settings").onclick = settings;
			createButton(toolbar, "Add linked files", { icon: "link" }).onclick = linked;
		}

		const body = el.createDiv({ cls: "glint-publish-body" });
		body.addEventListener("scroll", () => {
			this.bodyScrollTop = body.scrollTop;
		});
		this.renderSectionList(body);
		body.scrollTop = this.bodyScrollTop;

		const footer = el.createDiv({ cls: "glint-publish-footer" });
		this.selectedToggleEl = footer.createEl("button", { cls: "glint-selected-toggle" });
		this.selectedToggleEl.onclick = () => {
			this.tree.setSelectedOnly(!this.tree.selectedOnly);
			if (this.tree.selectedOnly) this.customCollapsed = false;
			this.renderSectionList(body);
			body.scrollTop = 0;
			this.updateSelectedToggle();
		};
		this.updateSelectedToggle();
		if (!this.view) createButton(footer, "Cancel").onclick = () => this.close();
		const publish = createButton(footer, this.view ? "Review" : "Review and publish", { cta: true });
		publish.disabled = this.selectedCount === 0 || this.resolvingLinks > 0;
		publish.addEventListener("click", () => void this.openReview());
		this.publishButtonEl = publish;
	}

	private updateSelectedToggle(): void {
		const button = this.selectedToggleEl;
		if (!button) return;
		const active = this.tree.selectedOnly;
		const text = `${this.selectedCount} selected`;
		button.empty();
		setIcon(button.createSpan({ cls: "glint-selected-icon" }), active ? "x" : "list-filter");
		button.createSpan({ text });
		button.disabled = !active && this.selectedCount === 0;
		button.toggleClass("is-active", active);
		setTooltip(button, `${text}. ${active ? "Show all files" : "Show selected files only"}`);
	}

	private selectPaths(paths: string[], next: boolean): void {
		const apply = () => {
			for (const path of paths) this.selection.set(path, next);
			if (next) void this.updateLinkedSelection(async () => {
				await this.markNewNotes(paths);
				await this.selectAndRevealAttachments(paths.filter(path => this.selected.has(path)));
			});
			else this.refreshSelection();
		};
		const added = next ? paths.filter(path => !this.selected.has(path)).length : 0;
		if (added <= CONFIRM_SELECTION) {
			apply();
			return;
		}
		const modal = new ConfirmationModal(this.app)
			.setTitle(`Select ${added} files?`)
			.setContent("Nothing is published until you review and confirm.");
		modal.addButton(button => button.setButtonText(`Select ${added} files`).setCta().onClick(apply));
		modal.addCancelButton();
		modal.open();
	}

	private markNewNotes(paths: readonly string[]): Promise<void> {
		const write = this.noteWrites.then(() => this.writePublishProperties(paths));
		this.noteWrites = write.catch(() => undefined);
		return write;
	}

	private async writePublishProperties(paths: readonly string[]): Promise<void> {
		for (const path of paths) {
			if (this.destroyed || this.phase !== "review") return;
			if (!this.selected.has(path) || !isMarkdownPath(path) || !this.budget) continue;
			const item = findItem(this.budget, path);
			if (item?.bucket !== "new") continue;
			const file = this.app.vault.getFileByPath(path);
			try {
				if (!file) throw new Error(path + " is no longer in the vault.");
				const bytes = new Uint8Array(await this.app.vault.readBinary(file));
				if (await gitBlobSha(bytes) !== item.blobSha) {
					throw new Error(path + " changed. Refresh the publish list and try again.");
				}
				const before = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
				const updated = inspectNote(before).markForPublish();
				if (updated === before) continue;
				await this.app.vault.process(file, current => {
					if (file.path !== path || current !== before) throw new Error(path + " changed. Refresh the publish list and try again.");
					return updated;
				});
				item.blobSha = await gitBlobSha(new TextEncoder().encode(updated));
				this.plugin.invalidateReviewCache();
			} catch (error) {
				this.selection.set(path, false);
				new Notice(error instanceof Error ? error.message : String(error));
			}
		}
	}

	private homepageGroup(budget: DiffBudget, status = homeStatus(this.plugin)) {
		return homepageChanges(budget, this.plugin.settings.pendingHome, status.path, status.conflict,
			this.plugin.settings.firstPublish);
	}

	private async openReview(): Promise<void> {
		if (this.reviewOpen || this.resolvingLinks > 0) return;
		await this.updateLinkedSelection(() => this.markNewNotes([...this.selected]));
		if (this.destroyed || this.phase !== "review" || this.reviewOpen) return;
		if (this.reviewKey !== this.plugin.reviewCacheKey()) {
			await this.loadReview(true);
			if (this.reviewKey === this.plugin.reviewCacheKey() && this.phase === "review") await this.openReview();
			return;
		}
		const budget = this.budget;
		const remote = this.remote;
		if (!budget || !remote || this.resolvingLinks > 0) return;
		if (this.selectedCount === 0) {
			new Notice("Please select at least one file.");
			return;
		}
		const home = this.homepageGroup(budget);
		const issue = home.validate(this.selected);
		if (issue) {
			new Notice(issue);
			return;
		}
		const items: DiffItem[] = [];
		for (const path of this.selected) {
			const item = findItem(budget, path);
			if (item) items.push(item);
		}
		items.sort((a, b) => Number(home.paths.has(b.path)) - Number(home.paths.has(a.path)) ||
			Number(isRemovalBucket(a.bucket)) - Number(isRemovalBucket(b.bucket)) || a.path.localeCompare(b.path));
		const repo = this.reviewedRepo;
		if (!repo) return;
		const key = this.reviewKey;
		if (items.some(item => item.path === siteIcon && !isRemovalBucket(item.bucket))) {
			const override = ["static/icon.png", "overrides/static/icon.png", "quartz/static/icon.png"].find(path => remote.repoPaths.has(path));
			if (override) {
				new Notice("Existing " + override + " takes priority. Resolve it in the repository or deselect the icon.");
				return;
			}
		}
		const manual = new Set(this.selection.manual);
		const configuration = items.some(item => item.path === CONFIG_PATH) ? this.configChanges : undefined;
		const bytes = configuration?.upserts[0]?.bytes;
		this.reviewOpen = true;
		new PublishReviewModal(
			this.app, this.plugin, repo, items,
			() => this.publish(items, repo, remote, key, manual, configuration),
			home.paths, path => path === CONFIG_PATH ? bytes : undefined,
			() => { this.reviewOpen = false; },
		).open(this.view);
	}

	private revealPaths(bucket: Bucket, paths: readonly string[]): void {
		let changed = false;
		for (const path of paths) {
			for (const key of this.tree.folderKeys(bucket, path)) {
				if (this.tree.collapsedFolders.delete(key)) changed = true;
			}
		}
		if (!changed && !(this.tree.selectedOnly && paths.length)) return;
		const body = this.contentEl.querySelector<HTMLElement>(".glint-publish-body");
		if (body) this.renderSectionList(body);
	}

	private countLabel(bucket: Bucket, picked: number, total: number): string {
		if (isRemovalBucket(bucket)) return picked ? picked + " to remove" : String(total);
		return picked && picked < total ? picked + "/" + total : String(total);
	}

	private refreshSelection(): void {
		for (const handle of this.sectionEls) {
			const selected = handle.matched.filter((item) => this.selected.has(item.path)).length;
			const total = handle.matched.length;
			handle.countEl.setText(this.countLabel(handle.spec.bucket, selected, total));
			if (handle.checkbox) updateCheckbox(handle.checkbox, selected, total);
			tallyTree(handle.root, this.selected);
			for (const { node, checkbox, countEl } of handle.folderEls.values()) {
				const total = node.total ?? 0;
				const picked = node.selectedCount ?? 0;
				updateCheckbox(checkbox, picked, total);
				countEl.setText(this.countLabel(handle.spec.bucket, picked, total));
			}
			for (const [path, { checkbox, reason, item }] of handle.fileEls) {
				this.updateReason(reason, item);
				const checked = this.selected.has(path);
				checkbox.toggleClass("is-checked", checked);
				checkbox.setAttribute("aria-checked", String(checked));
				checkbox.parentElement?.toggleClass("is-selected", checked);
			}
		}
		this.updateSelectedToggle();
		if (this.publishButtonEl) this.publishButtonEl.disabled = this.selectedCount === 0 || this.resolvingLinks > 0;
	}

	private renderSectionList(body: HTMLElement): void {
		const budget = this.budget;
		if (!budget) return;
		this.sectionEls = [];
		this.tree.keepSelected(this.selected);
		body.empty();
		let visibleSections = 0;
		const custom = this.tree.filterItems([...budget.changed, ...budget.new].filter(item => (item.path === CONFIG_PATH && this.configChanges || assets.has(item.path))));
		if (custom.length) {
			this.renderSection(body, { bucket: "changed", title: "Site customization", custom: true }, custom);
			visibleSections++;
		}
		for (const section of SECTIONS) {
			const items = isRemovalBucket(section.bucket) ? budget[section.bucket] : budget[section.bucket].filter(item => !(item.path === CONFIG_PATH && this.configChanges || assets.has(item.path)));
			if (items.length === 0) continue;
			const matched = this.tree.filterItems(items);
			if (matched.length === 0) continue;
			if (this.view && section.bucket === "unchanged" && items.length === bucketTotal(budget) && !this.tree.filtered) {
				const status = body.createDiv({ cls: "glint-live-status", attr: { role: "status" } });
				setIcon(status.createSpan(), "check-circle");
				status.createSpan({ text: "No local changes to publish" });
			}
			visibleSections += 1;
			this.renderSection(body, section, matched);
		}
		if (visibleSections === 0) {
			const empty = body.createDiv({ cls: "glint-empty" });
			setIcon(empty.createSpan({ cls: "glint-empty-icon" }), "check-circle");
			if (this.tree.filtered) {
				empty.createEl("p", { text: this.tree.search.trim() ? "No files match the search." : "No files selected." });
				return;
			}
			empty.createEl("h3", { text: "Everything is live" });

			empty.createEl("p", {
				cls: "glint-muted",
				text: "No local changes to publish. Your selected notes match the live site.",
			});
		}
	}

	private renderSection(
		parent: HTMLElement,
		section: SectionSpec,
		matched: DiffItem[],
	): void {
		const wrapper = parent.createDiv({ cls: "glint-section" });
		const header = wrapper.createDiv({
			cls: "glint-section-header",
			attr: { role: "button", tabindex: "0" },
		});
		const caret = header.createSpan({ cls: "glint-section-caret" });
		const selected = matched.filter(item => this.selected.has(item.path)).length;
		const removal = isRemovalBucket(section.bucket);
		let checkbox: HTMLButtonElement | undefined;
		if (!removal && !section.custom) {
			checkbox = checkboxButton(header, selected === matched.length, selected > 0 && selected < matched.length,
				"Select " + section.title, next => this.selectPaths(matched.map(item => item.path), next));
		}
		header.createSpan({ cls: "glint-section-title", text: section.title });
		const countEl = header.createSpan({ cls: "glint-section-count",
			text: this.countLabel(section.bucket, selected, matched.length) });
		const handle: SectionHandle = {
			spec: section,
			checkbox,
			matched,
			root: buildTree(matched),
			tree: wrapper.createDiv({ cls: "glint-tree" }),
			caret,
			countEl,
			folderEls: new Map(),
			fileEls: new Map(),
		};
		this.sectionEls.push(handle);
		this.paintSection(handle);

		if (handle.root.children.size) {
			const actions = header.createDiv({ cls: "glint-section-actions" });
			const foldButton = (label: string, icon: string, expand: boolean) => {
				createIconButton(actions, icon, `${label} in ${section.title}`).onclick = event => {
					event.stopPropagation();
					this.foldSection(handle, expand);
				};
			};
			foldButton("Expand all", "chevrons-up-down", true);
			foldButton("Collapse all", "chevrons-down-up", false);
		}
		if (checkbox) header.append(checkbox);

		const toggle = (): void => {
			this.setSectionCollapsed(section, !this.isSectionCollapsed(section));
			this.paintSection(handle);
		};
		header.addEventListener("click", toggle);
		header.addEventListener("keydown", (event) => {
			if (event.target !== header) return;
			if (event.key === "Enter" || event.key === " ") {
				event.preventDefault();
				toggle();
			}
		});
	}

	private isSectionCollapsed(spec: SectionSpec): boolean {
		return spec.custom ? this.customCollapsed : this.tree.collapsed.has(spec.bucket);
	}

	private setSectionCollapsed(spec: SectionSpec, collapsed: boolean): void {
		if (spec.custom) this.customCollapsed = collapsed;
		else if (collapsed) this.tree.collapsed.add(spec.bucket);
		else this.tree.collapsed.delete(spec.bucket);
	}

	private foldSection(handle: SectionHandle, expand: boolean): void {
		const { spec, matched } = handle;
		for (const item of matched) {
			for (const key of this.tree.folderKeys(spec.bucket, item.path)) {
				if (expand) this.tree.collapsedFolders.delete(key);
				else this.tree.collapsedFolders.add(key);
			}
		}
		if (expand) this.setSectionCollapsed(spec, false);
		this.paintSection(handle);
	}

	private paintSection(handle: SectionHandle): void {
		const collapsed = this.isSectionCollapsed(handle.spec);
		handle.caret.parentElement?.setAttribute("aria-expanded", String(!collapsed));
		setIcon(handle.caret, collapsed ? "chevron-right" : "chevron-down");
		handle.tree.empty();
		handle.folderEls.clear();
		handle.fileEls.clear();
		if (collapsed) return;
		tallyTree(handle.root, this.selected);
		this.renderChildren(handle, handle.tree, handle.root, 0);
	}

	private renderChildren(
		handle: SectionHandle,
		parent: HTMLElement,
		node: FolderNode,
		depth: number,
	): void {
		const folders = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name));
		for (const child of folders) {
			if ((child.total ?? 0) === 0) continue;
			const selectedCount = child.selectedCount ?? 0;
			const all = selectedCount === child.total;
			const key = this.tree.folderKey(handle.spec.bucket, child.path);
			const collapsed = this.tree.collapsedFolders.has(key);
			const row = parent.createDiv({
				cls: "glint-folder-row glint-tree-row",
				attr: { role: "button", tabindex: "0", "aria-expanded": String(!collapsed) },
			});
			row.style.setProperty("--glint-row-indent", `${depth * 16}px`);
			const caret = row.createSpan({ cls: "glint-tree-caret" });
			setIcon(caret, collapsed ? "chevron-right" : "chevron-down");
			const checkbox = checkboxButton(
				row,
				all,
				selectedCount > 0 && !all,
				`Select ${child.path}`,
				(next) => this.selectPaths(collectPaths(child), next),
			);
			if (isRemovalBucket(handle.spec.bucket)) checkbox.remove();
			const folderIcon = row.createSpan({ cls: "glint-folder-label" });
			setIcon(folderIcon, "folder");
			row.createSpan({ cls: "glint-row-name", text: child.name });
			const countEl = row.createSpan({
				cls: "glint-folder-count",
				text: this.countLabel(handle.spec.bucket, selectedCount, child.total ?? 0),
			});
			// The checkbox sits apart on the right so clicking a folder opens it.
			if (!isRemovalBucket(handle.spec.bucket)) row.append(checkbox);
			handle.folderEls.set(child.path, { node: child, checkbox, countEl });

			const body = parent.createDiv({ cls: "glint-tree-branch" });
			body.style.setProperty("--glint-row-indent", `${depth * 16}px`);
			let filled = !collapsed;
			if (filled) {
				this.renderChildren(handle, body, child, depth + 1);
			}

			const toggle = (): void => {
				const open = this.tree.collapsedFolders.has(key);
				if (open) {
					this.tree.collapsedFolders.delete(key);
					row.setAttribute("aria-expanded", "true");
					setIcon(caret, "chevron-down");
					if (!filled) {
						filled = true;
						this.renderChildren(handle, body, child, depth + 1);
					}
					body.show();
					return;
				}
				this.tree.collapsedFolders.add(key);
				row.setAttribute("aria-expanded", "false");
				setIcon(caret, "chevron-right");
				body.hide();
			};
			row.addEventListener("click", toggle);
			row.addEventListener("keydown", (event) => {
				if ((event.target as HTMLElement).closest(".glint-checkbox")) return;
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					toggle();
				}
			});
		}
		const files = node.files.sort((a, b) => a.path.localeCompare(b.path));
		if (files.length === 0) return;
		// Reserve the rows' height and draw them once they scroll into view, so large vaults open quickly.
		const pending = parent.createDiv({ cls: "glint-tree-pending" });
		pending.style.setProperty("--glint-pending-rows", String(Math.min(FILE_PAGE, files.length)));
		this.whenVisible(pending, () => {
			pending.remove();
			this.renderFiles(handle, parent, files, depth, 0);
		});
	}

	private whenVisible(el: HTMLElement, draw: () => void): void {
		this.filesObserver ??= new IntersectionObserver((entries, observer) => {
			for (const { target, isIntersecting } of entries) {
				if (!isIntersecting) continue;
				observer.unobserve(target);
				this.pendingFiles.get(target)?.();
			}
		});
		this.pendingFiles.set(el, draw);
		this.filesObserver.observe(el);
	}

	private renderFiles(
		handle: SectionHandle,
		parent: HTMLElement,
		files: DiffItem[],
		depth: number,
		start: number,
	): void {
		const end = start + FILE_PAGE;
		for (const item of files.slice(start, end)) this.renderFileRow(handle, parent, item, depth);
		const remaining = files.length - end;
		if (remaining <= 0) return;
		const more = parent.createDiv({ cls: "glint-tree-more" });
		const label = remaining > FILE_PAGE ? `Show ${FILE_PAGE} more of ${remaining}` : `Show ${remaining} more`;
		createButton(more, label).addEventListener("click", () => {
			more.remove();
			this.renderFiles(handle, parent, files, depth, end);
		});
	}

	private renderFileRow(
		handle: SectionHandle,
		parent: HTMLElement,
		item: DiffItem,
		depth: number,
	): void {
		const checked = this.selected.has(item.path);
		const row = parent.createDiv({ cls: "glint-file-row glint-tree-row" });
		row.style.setProperty("--glint-row-indent", `${depth * 16 + 22}px`);
		row.toggleClass("is-selected", checked);
		const checkbox = checkboxButton(
			row,
			checked,
			false,
			isRemovalBucket(item.bucket) ? `Remove ${item.path} from site` : `Select ${item.path}`,
			(next) => {
				this.selection.set(item.path, next);
				if (next) {
					void this.updateLinkedSelection(async () => {
						await this.markNewNotes([item.path]);
						if (this.selected.has(item.path)) await this.selectAndRevealAttachments([item.path]);
					});
				} else this.refreshSelection();
			},
			false,
		);
		const removal = isRemovalBucket(item.bucket);
		if (removal) {
			checkbox.remove();
			row.addClass("glint-live-row");
		}

		const icon = row.createSpan({ cls: "glint-file-icon" });
		setIcon(icon, fileIcon(item));
		const label = row.createDiv({ cls: "glint-file-label" });
		label.createSpan({ cls: "glint-row-name", text: baseName(item.path) });
		if (removal && checked) label.createSpan({ cls: "glint-error", text: "Remove from site" });
		const reason = (this.view ? label : row).createSpan({ cls: "glint-row-reason" });
		this.updateReason(reason, item);
		if (!removal) handle.fileEls.set(item.path, { checkbox, reason, item });
		row.oncontextmenu = event => {
			event.preventDefault();
			this.showRowMenu(item, event);
		};
		label.setAttribute("role", "button");
		label.tabIndex = 0;
		label.onkeydown = event => {
			if (event.key === "Enter" || event.key === " ") {
				event.preventDefault();
				label.click();
			}
		};
		label.onclick = () => this.preview(item);
		// The menu would only repeat what selecting the name does.
		if ((item.path === CONFIG_PATH && this.configChanges || assets.has(item.path)) && !removal) {
			row.append(checkbox);
			return;
		}
		if (this.view) {
			createIconButton(row, "ellipsis", "Actions for " + item.path).onclick = event => this.showRowMenu(item, event);
			if (!removal) row.append(checkbox);
			return;
		}
		const actions = row.createDiv({ cls: "glint-row-actions" });
		const more = createIconButton(actions, "more-horizontal", `Actions for ${item.path}`);
		more.addEventListener("click", (event) => {
			event.stopPropagation();
			this.showRowMenu(item, event);
		});
		if (!removal) row.append(checkbox);
	}

	private updateReason(el: HTMLElement, item: DiffItem): void {
		const reason = this.changedSinceReview.has(item.path)
			? "Changed since review"
			: this.selection.isReferenced(item.path)
				? "Referenced by a selected file"
				: item.bucket === "unchanged" ? undefined
				// This section mixes both kinds, so its title does not tell them apart.
				: item.path === CONFIG_PATH && this.configChanges ? item.reason
				: assets.has(item.path) && !isRemovalBucket(item.bucket) ? (item.bucket === "new" ? "New" : "Changed")
				: item.reason;
		el.setText(reason ?? "");
		el.toggle(Boolean(reason));
	}

	private preview(item: DiffItem): void {
		if (!this.reviewedRepo) return;
		new PreviewModal(this.app, this.plugin, this.reviewedRepo, [item], { onOpenFile: () => this.close(), readConfiguration: this.readConfiguration }).open(this.view);
	}

	private showRowMenu(item: DiffItem, event: MouseEvent): void {
		const menu = new Menu();
		if (item.bucket === "unchanged" || item.bucket === "deleted") {
			const selected = this.selected.has(item.path);
			menu.addItem(entry => entry.setTitle(selected ? "Cancel removal" : "Remove from site")
				.setIcon(selected ? "undo" : "trash-2").onClick(() => {
					this.selection.set(item.path, !selected);
					this.render();
				}));
		}
		if ((item.path === CONFIG_PATH && this.configChanges || assets.has(item.path))) {
			menu.addItem(entry => entry.setTitle(item.remoteSha ? "Compare with live version" : "Preview")
				.setIcon(item.remoteSha ? "git-compare" : "eye").onClick(() => this.preview(item)));
			menu.showAtMouseEvent(event);
			return;
		}
		menu.addItem((entry) =>
			entry
				.setTitle("Open file")
				.setIcon("file-text")
				.onClick(() => {
					void this.app.workspace.openLinkText(item.path, "", Boolean(this.view));
					if (!this.view) this.close();
				}),
		);
		const liveUrl = item.remoteSha ? this.plugin.publishUrlFor(item.path) : null;
		if (liveUrl) {
			menu.addItem((entry) =>
				entry
					.setTitle("Open site")
					.setIcon("globe")
					.onClick(() => openExternal(liveUrl)),
			);
			menu.addItem((entry) =>
				entry
					.setTitle("Show site link")
					.setIcon("copy")
					.onClick(() => this.plugin.showPublishUrl(liveUrl)),
			);
		}
		if (item.remoteSha) {
			menu.addItem((entry) =>
				entry
					.setTitle("Compare with live version")
					.setIcon("git-compare")
					.onClick(() => this.preview(item)),
			);
			menu.addSeparator();
			menu.addItem((entry) =>
				entry
					.setTitle("Use live version")
					.setIcon("download")
					.onClick(() => void this.plugin.confirmUseLiveVersion(item)),
			);
		}
		menu.showAtMouseEvent(event);
	}

	private get selectedCount(): number {
		if (!this.budget) return 0;
		return this.selected.size;
	}

	private async selectAllLinked(): Promise<Set<string>> {
		const budget = this.budget;
		if (!budget) return new Set();
		const added = new Set<string>();
		const visited = new Set<string>();
		const queue = [...this.selected].filter((path) => hasPath(budget, path) && hasFileLinks(path));
		while (queue.length > 0) {
			const path = queue.shift();
			if (!path || visited.has(path)) continue;
			visited.add(path);
			const picked = await this.selectLinkedPaths([path], { includeNotes: true });
			for (const next of picked) {
				if (added.has(next)) continue;
				added.add(next);
				if (hasFileLinks(next)) queue.push(next);
			}
		}
		for (const section of SECTIONS) this.revealPaths(section.bucket, [...added]);
		return added;
	}

	private async addLinkedFiles(): Promise<void> {
		if (!this.budget) return;
		const added = await this.selectAllLinked();
		new Notice(
			added.size === 0
				? "No additional linked files to add."
				: `${added.size} linked file${added.size === 1 ? "" : "s"} added.`,
		);
		this.render();
	}

	private async publish(
		items: readonly DiffItem[], repo: RepoSettings, remote: RemoteContent, key: string,
		manual: ReadonlySet<string>, configuration: typeof this.configChanges,
	): Promise<void> {
		if (this.phase !== "review" || this.destroyed) return;
		this.phase = "publishing";
		this.error = "";
		const removals = items.filter(item => isRemovalBucket(item.bucket)).length;
		const pendingKey = siteKey(repo);
		const pending = this.plugin.settings.pendingSites?.[pendingKey];
		const uploads = { done: 0, total: items.length - removals + (configuration ? configuration.upserts.length - 1 : 0) };
		this.uploads = uploads;
		const sizes = items.filter(item => !isRemovalBucket(item.bucket))
			.map(item => this.app.vault.getFileByPath(item.path)?.stat.size ?? 0);
		this.plugin.log.add("publish started", {
			uploads: uploads.total,
			removals,
			totalKB: Math.ceil(sizes.reduce((sum, size) => sum + size, 0) / 1024),
			largestKB: Math.ceil(sizes.reduce((largest, size) => Math.max(largest, size), 0) / 1024),
		});
		this.render();
		try {
			if (this.plugin.reviewCacheKey() !== key) {
				throw new ReviewConflict("The site or folders changed. Review the latest changes.");
			}
			const branch = await this.plugin.api.getBranch(repo.owner, repo.name, repo.branch);
			if (branch.commit.sha !== remote.baseCommitSha) {
				throw new ReviewConflict("The branch changed on GitHub. Review the latest changes.");
			}
			const upserts: Array<{
				repoPath: string;
				size: number;
				executable?: boolean;
				read: () => Promise<Uint8Array>;
			}> = [];
			const deletions: string[] = [];
			for (const item of items) {
				const path = item.path;
				if (path === CONFIG_PATH && configuration) {
					for (const file of configuration.upserts) {
						upserts.push({ repoPath: file.repoPath, executable: file.executable, size: file.bytes.length, read: async () => file.bytes });
					}
					continue;
				}
				if (isRemovalBucket(item.bucket)) {
					deletions.push(destination(repo.contentFolder, path));
					continue;
				}
				if (item.bucket !== "new" && item.bucket !== "changed") continue;
				const stat = assets.has(path) ? await this.app.vault.adapter.stat(path) : this.app.vault.getFileByPath(path)?.stat;
				if (!stat) throw new ReviewConflict(path + " is no longer in the vault. Review the latest changes.");
				upserts.push({
					repoPath: destination(repo.contentFolder, path),
					size: stat.size,
					read: async () => {
						const bytes = await readLocal(this.app.vault, path);
						if (path === siteIcon) await validateIcon(bytes);
						if (await gitBlobSha(bytes) !== item.blobSha) {
							throw new ReviewConflict(`${path} changed in the vault. Review the latest changes.`);
						}
						return bytes;
					},
				});
			}
			const result = await commitFiles(this.plugin.api, {
				owner: repo.owner,
				repo: repo.name,
				branch: repo.branch,
				baseCommitSha: remote.baseCommitSha,
				baseTreeSha: remote.baseTreeSha,
				message: DEFAULT_COMMIT_MESSAGE,
				upserts,
				deletions,
				beforeUpdate: async () => {
					if (this.budget) {
						const issue = this.homepageGroup(this.budget).validate(new Set(items.map(item => item.path)));
						if (issue) throw new ReviewConflict(issue);
					}
					const latest = await this.plugin.api.getBranch(repo.owner, repo.name, repo.branch);
					if (latest.commit.sha !== remote.baseCommitSha || this.plugin.reviewCacheKey() !== key) {
						throw new ReviewConflict("The branch or publish settings changed. Review the latest changes.");
					}
				},
				onFile: (_path, state) => {
					if (state !== "uploaded") return;
					uploads.done += 1;
					this.updateUploads();
				},
			});
			this.plugin.log.add("publish saved");
			this.commitSha = result.commitSha;
			if (configuration && pending && this.plugin.settings.pendingSites?.[pendingKey] === pending) {
				delete this.plugin.settings.pendingSites[pendingKey];
				if (pending.themePreset) (this.plugin.settings.themePresets ??= {})[pendingKey] = pending.themePreset;
				const config = readConfigValues(configuration.text);
				if (config && siteKey(this.plugin.settings.repo) === pendingKey) {
					this.plugin.settings.siteCache = { pageTitle: config.pageTitle, baseUrl: config.baseUrl };
				}
				await this.plugin.saveSettings();
			}
			const pendingHome = this.plugin.settings.pendingHome;
			if (this.plugin.settings.firstPublish || pendingHome?.some(path => items.some(item => item.path === path))) {
				this.plugin.settings.pendingHome = [];
				this.plugin.settings.firstPublish = false;
				void this.plugin.saveSettings();
			}
			this.committedRepo = repo;
			this.plugin.invalidateReviewCache();
			this.phase = "build";
			this.render();
			this.watchBuild(repo.owner, repo.name, result.commitSha, remote.repoPaths.has(WORKFLOW_PATH) ? WORKFLOW_PATH : undefined);
		} catch (error) {
			const status =
				typeof error === "object" && error !== null && "status" in error
					? (error as { status: number }).status
					: 0;
			if (error instanceof ReviewConflict || status === 409 || status === 422) {
				this.plugin.invalidateReviewCache();
				this.phase = "conflict";
				this.plugin.log.error("publish conflict", error, { uploaded: uploads.done });
				this.restoreSelection = { items: this.plugin.reviewCacheKey() === key ? items : [], manual };
				this.error = error instanceof ReviewConflict
					? error.message
					: "GitHub rejected the commit. Review the current branch and try again.";
				if (!this.destroyed) await this.loadReview();
				return;
			} else {
				this.phase = "error";
				this.plugin.log.error("publish failed", error, { uploaded: uploads.done });
				this.restoreSelection = { items: this.plugin.reviewCacheKey() === key ? items : [], manual };
				this.error = error instanceof Error ? error.message : String(error);
			}
			this.render();
		}
	}

	private watchBuild(owner: string, repo: string, sha: string, workflow?: string): void {
		this.unsubscribeBuild?.();
		this.plugin.buildWatcher.watch(owner, repo, sha, workflow);
		this.unsubscribeBuild = this.plugin.buildWatcher.subscribe(state => this.applyBuildState(state));
	}

	private applyBuildState(state: BuildState): void {
		if (this.destroyed) return;
		this.buildState = state;
		if (state.phase === "success") this.phase = "done";
		else if (state.phase === "failure" || state.phase === "cancelled") {
			this.phase = "error";
		} else this.phase = "build";
		this.render();
	}

	private updateUploads(): void {
		if (this.phase !== "publishing" || !this.uploads) return;
		const { done, total } = this.uploads;
		if (done >= total) return this.render();
		this.contentEl.querySelector(".glint-status-count")?.setText(`${done} of ${total}`);
		const fill = this.contentEl.querySelector<HTMLElement>(".glint-progress-fill");
		if (fill) fill.style.width = `${(done / total) * 100}%`;
	}

	private get buildStopped(): boolean {
		return this.phase === "error" && (this.buildState?.phase === "failure" || this.buildState?.phase === "cancelled");
	}

	private statusText(): { title: string; message: string } {
		const site = this.plugin.getSiteUrl()?.replace(/^https?:\/\//, "") ?? "your site";
		switch (this.phase) {
			case "publishing": return { title: "Publishing…", message: site };
			case "build": return { title: "Updating your site…", message: "You can close this. GitHub will finish the update." };
			case "done": return { title: "Published", message: "Changes can take a few minutes to appear." };
			case "conflict": return { title: "Review is out of date", message: this.error };
		}
		if (this.buildStopped) {
			return {
				title: this.buildState?.phase === "cancelled" ? "Site update cancelled" : "Site update failed",
				message: "Your files are saved on GitHub, but the site was not updated.",
			};
		}
		return { title: this.uploads ? "Publish failed" : this.needsSetup ? "Setup needed" : "Could not load changes", message: this.error };
	}

	private get needsSetup(): boolean {
		return !this.plugin.isLoggedIn || !this.plugin.isSiteConfigured;
	}

	/** One layout for every publish result: outcome, steps, then actions. */
	private renderStatus(el: HTMLElement): void {
		const failed = this.phase === "error" || this.phase === "conflict";
		const { title, message } = this.statusText();
		const status = el.createDiv({ cls: "glint-status", attr: { role: failed ? "alert" : "status" } });
		if (failed || this.phase === "done") {
			setIcon(status.createDiv({ cls: `glint-status-icon ${failed ? "is-failed" : "is-done"}` }), failed ? "x" : "check");
		} else status.createDiv({ cls: "glint-spinner" });
		status.createDiv({ cls: "glint-status-title", text: title });
		status.createDiv({ cls: "glint-muted glint-status-message", text: message });
		if (this.uploads) this.renderSteps(el, this.uploads, failed);
		if (this.phase === "build" && this.buildState?.message) {
			el.createDiv({ cls: "glint-muted glint-hint", text: this.buildState.message });
		}
		if (this.phase !== "publishing") this.renderStatusActions(el, failed);
	}

	private renderSteps(el: HTMLElement, uploads: { done: number; total: number }, failed: boolean): void {
		const current = this.phase === "done" ? 3 : this.commitSha ? 2 : uploads.done >= uploads.total ? 1 : 0;
		if (this.phase === "publishing" && current === 0) progressBar(el, uploads.done / uploads.total);
		const list = el.createDiv({ cls: "glint-setup-list glint-status-steps", attr: { role: "list" } });
		const steps = [
			{ label: "Upload files", detail: uploads.total ? `${uploads.done} of ${uploads.total}` : "" },
			{ label: "Save to GitHub", detail: this.commitSha.slice(0, 7) },
			{ label: "Update site", detail: this.commitSha && this.buildState ? buildPhaseLabel(this.buildState) : "" },
		];
		steps.forEach(({ label, detail }, index) => {
			const [state, icon, spoken] = index < current ? ["done", "check", "Done"]
				: index > current ? ["pending", "circle", "Not started"]
				: failed ? ["failed", "x", "Failed"] : ["active", "loader", "In progress"];
			const row = list.createDiv({ cls: "glint-setup-row", attr: { role: "listitem" } });
			setIcon(row.createSpan({ cls: `glint-setup-icon is-${state}`, attr: { role: "img", "aria-label": spoken ?? "" } }), icon ?? "");
			row.createSpan({ text: label });
			row.createSpan({ cls: `glint-setup-state${index === 0 ? " glint-status-count" : ""}`, text: detail });
		});
	}

	private renderStatusActions(el: HTMLElement, failed: boolean): void {
		const footer = el.createDiv({ cls: "glint-publish-footer" });
		const repo = this.committedRepo;
		const runUrl = this.buildState?.run?.html_url ?? (repo ? `https://github.com/${repo.owner}/${repo.name}/actions` : "");
		if (failed && !this.needsSetup) {
			createButton(footer, "View log").onclick = () => new DebugLogModal(this.app, this.plugin).open();
		}
		if (this.phase === "build" && this.buildState?.run) {
			createButton(footer, "View on GitHub", { icon: "external-link" }).onclick = () => openExternal(runUrl);
		}
		const site = this.plugin.getSiteUrl();
		if (this.phase === "done" && site) createButton(footer, "Open site", { icon: "external-link" }).onclick = () => openExternal(site);
		createButton(footer, this.phase === "done" ? "Done" : "Close", { cta: !failed }).onclick = () => this.close();
		if (!failed) return;
		if (this.buildStopped) {
			createButton(footer, "View on GitHub", { cta: true, icon: "external-link" }).onclick = () => openExternal(runUrl);
		} else if (this.needsSetup) {
			createButton(footer, "Open setup", { cta: true }).onclick = () => {
				this.close();
				this.plugin.openOnboarding();
			};
		} else if (this.repoMissing) {
			createButton(footer, "Open settings", { cta: true }).onclick = () => {
				if (!this.view) this.close();
				this.plugin.openSettings();
			};
		} else {
			createButton(footer, this.phase === "conflict" ? "Review changes" : "Try again", { cta: true }).onclick = () => void this.loadReview();
		}
	}
}

function extractFileTargets(path: string, text: string): string[] {
	if (!path.endsWith(".canvas")) return extractLinkTargets(text);
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed !== "object" || parsed === null) return [];
		const nodes = (parsed as { nodes?: unknown }).nodes;
		if (!Array.isArray(nodes)) return [];
		const targets: string[] = [];
		for (const node of nodes) {
			if (typeof node !== "object" || node === null) continue;
			const file = (node as { file?: unknown }).file;
			if (typeof file === "string" && file.trim()) targets.push(file.trim());
		}
		return targets;
	} catch {
		return [];
	}
}

function hasFileLinks(path: string): boolean {
	return isMarkdownPath(path) || path.toLowerCase().endsWith(".canvas");
}
