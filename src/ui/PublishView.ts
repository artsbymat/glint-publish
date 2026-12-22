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
		const leaf = workspace.getLeaf("tab");
		opening.set(leaf, this);
		try {
			await leaf.setViewState({ type: PUBLISH_VIEW, active: true });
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

	needsRefresh(): boolean { return false; }
	refresh(): void {}

	abstract onOpen(): void;
	abstract onClose(): void;
}
