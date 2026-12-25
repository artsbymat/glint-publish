import { App, ItemView, Modal, Notice, Platform, WorkspaceLeaf } from "obsidian";

export const PUBLISH_VIEW = "glint-publish";

const opening = new WeakMap<WorkspaceLeaf, PublishScreen>();

export class PublishView extends ItemView {
	private screens: PublishScreen[] = [];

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

	settingsChanged(): void {
		const root = this.screens[0];
		if (!root?.needsRefresh()) return;
		while (this.screens.length > 1) this.screens.pop()?.unmount();
		root.modalEl.show();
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
	}

	pop(screen: PublishScreen): void {
		if (this.screens.at(-1) !== screen) return;
		this.screens.pop();
		screen.unmount();
		const previous = this.screens.at(-1);
		if (previous) previous.modalEl.show();
		else this.leaf.detach();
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
