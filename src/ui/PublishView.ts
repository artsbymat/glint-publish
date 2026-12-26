import { App, ItemView, Modal, Notice, Platform, ViewStateResult, WorkspaceLeaf } from "obsidian";

export const PUBLISH_VIEW = "glint-publish";

const opening = new WeakMap<WorkspaceLeaf, PublishScreen>();

export class PublishView extends ItemView {
	private screens: PublishScreen[] = [];
	/** Screens recorded in the tab history, which Android's Back button walks through. */
	private depth = 1;
	private syncing = false;

	constructor(leaf: WorkspaceLeaf, private readonly restore: () => PublishScreen) {
		super(leaf);
	}

	getViewType(): string { return PUBLISH_VIEW; }
	getDisplayText(): string { return "Glint Publish"; }
	getIcon(): string { return "cloud-upload"; }

	async onOpen(): Promise<void> {
		this.contentEl.addClass("glint-publish-view");
		this.push(opening.get(this.leaf) ?? this.restore());
	}

	getState(): Record<string, unknown> {
		return { ...super.getState(), depth: this.depth };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		await super.setState(state, result);
		const depth = (state as { depth?: unknown } | null)?.depth;
		if (typeof depth !== "number") return;
		if (this.syncing) {
			result.history = depth > this.depth;
			this.depth = depth;
			return;
		}
		// Closed screens cannot be reopened, so going forward stays on the current one.
		this.depth = Math.max(1, Math.min(depth, this.screens.length));
		if (this.screens.length <= this.depth) return;
		while (this.screens.length > this.depth) this.screens.pop()?.unmount();
		this.screens.at(-1)?.modalEl.show();
	}

	/** Matches the tab history to the open screens. */
	private async syncHistory(): Promise<void> {
		if (this.syncing) return;
		this.syncing = true;
		try {
			while (this.screens.length && this.depth !== this.screens.length) {
				const before = this.depth;
				if (before < this.screens.length) {
					// Obsidian records only navigable views, but notes must not open over this tab.
					this.navigation = true;
					await this.leaf.setViewState({ type: PUBLISH_VIEW, state: { depth: before + 1 } });
					this.navigation = false;
				} else {
					await (this.leaf as WorkspaceLeaf & { history?: { back(): Promise<void> } }).history?.back();
				}
				if (this.depth === before) this.depth = this.screens.length;
			}
		} finally {
			this.navigation = false;
			this.syncing = false;
		}
	}

	settingsChanged(): void {
		const root = this.screens[0];
		if (!root?.needsRefresh()) return;
		while (this.screens.length > 1) this.screens.pop()?.unmount();
		root.modalEl.show();
		void this.syncHistory();
		root.refresh();
	}

	async onClose(): Promise<void> {
		for (const screen of this.screens.reverse()) screen.unmount();
		this.screens = [];
	}

	/** Handles a screen requested while this tab is already open. */
	show(screen: PublishScreen): void {
		const root = this.screens[0];
		if (root?.isBusy()) {
			if (screen.startsFresh) new Notice("Wait for the current publish to finish.");
			return;
		}
		if (screen.isOverlay) {
			if (screen.startsFresh || this.screens.at(-1)?.constructor !== screen.constructor) this.push(screen);
			return;
		}
		if (!screen.startsFresh && root?.resume(this.screens.length > 1)) return;
		while (this.screens.length) this.screens.pop()?.unmount();
		this.push(screen);
	}

	push(screen: PublishScreen): void {
		this.screens.at(-1)?.modalEl.hide();
		this.screens.push(screen);
		screen.mount(this, this.contentEl);
		void this.syncHistory();
	}

	pop(screen: PublishScreen): void {
		if (this.screens.at(-1) !== screen) return;
		this.screens.pop();
		screen.unmount();
		const previous = this.screens.at(-1);
		if (!previous) {
			this.leaf.detach();
			return;
		}
		previous.modalEl.show();
		void this.syncHistory();
	}
}

export abstract class PublishScreen {
	modalEl!: HTMLElement;
	titleEl!: HTMLElement;
	contentEl!: HTMLElement;
	protected view?: PublishView;
	private modal?: Modal;

	constructor(protected readonly app: App) {}

	open(view?: PublishView): void {
		if (view) {
			view.push(this);
		} else if (Platform.isMobile) {
			void this.openTab().catch(() => new Notice("Could not open the Glint Publish tab."));
		} else {
			this.openModal();
		}
	}

	openModal(): void {
		const modal = new Modal(this.app);
		this.modal = modal;
		modal.onOpen = () => {
			this.modalEl = modal.modalEl;
			this.titleEl = modal.titleEl;
			this.contentEl = modal.contentEl;
			this.onOpen();
		};
		modal.onClose = () => this.onClose();
		modal.open();
	}

	private async openTab(): Promise<void> {
		const workspace = this.app.workspace;
		let existing: WorkspaceLeaf | undefined = workspace.getLeavesOfType(PUBLISH_VIEW)[0];
		if (existing?.view instanceof PublishView) {
			await workspace.revealLeaf(existing);
			existing.view.show(this);
			return;
		}
		if (existing && !existing.isDeferred) {
			// Reloading or updating the plugin leaves a dead placeholder tab behind.
			existing.detach();
			existing = undefined;
		}
		// A restored tab stays deferred until revealed, then opens this screen.
		const leaf = existing ?? workspace.getLeaf("tab");
		opening.set(leaf, this);
		try {
			if (!existing) await leaf.setViewState({ type: PUBLISH_VIEW, active: true });
			await workspace.revealLeaf(leaf);
			if (!(leaf.view instanceof PublishView)) throw new Error("Publish view unavailable.");
		} catch (error) {
			leaf.detach();
			throw error;
		} finally {
			opening.delete(leaf);
		}
	}

	mount(view: PublishView, parent: HTMLElement): void {
		this.view = view;
		this.modalEl = parent.createDiv({ cls: "glint-publish-screen" });
		this.titleEl = this.modalEl.createEl("h2", { cls: "glint-screen-title" });
		this.contentEl = this.modalEl.createDiv({ cls: "modal-content" });
		this.onOpen();
	}

	unmount(): void {
		this.onClose();
		this.modalEl.remove();
		this.view = undefined;
	}

	close(): void {
		if (this.view) this.view.pop(this);
		else this.modal?.close();
	}

	/** Opens on top of the current screen instead of replacing it. */
	get isOverlay(): boolean { return false; }
	/** Must not continue from what the tab already shows. */
	get startsFresh(): boolean { return false; }
	isBusy(): boolean { return false; }
	/** Continues an existing screen; returns false when it should be replaced. */
	resume(_covered: boolean): boolean { return false; }
	needsRefresh(): boolean { return false; }
	refresh(): void {}

	abstract onOpen(): void;
	abstract onClose(): void;
}
