import { describe, expect, it, vi } from "vitest";
import type { App, WorkspaceLeaf } from "obsidian";
import { PublishScreen, PublishView } from "../src/ui/PublishView";

class Screen extends PublishScreen {
	fresh = false;
	busy = false;
	resumable = true;
	resume = vi.fn(() => this.resumable);
	unmount = vi.fn();
	get startsFresh() { return this.fresh; }
	isBusy() { return this.busy; }
	mount = vi.fn();
	onOpen() {}
	onClose() {}
}

class Overlay extends Screen {
	get isOverlay() { return true; }
}

/** Records and restores view state the way Obsidian's tab history does. */
class Leaf {
	view!: PublishView;
	detach = vi.fn();
	private entries: Record<string, unknown>[] = [];
	history = {
		back: async () => {
			const state = this.entries.pop();
			if (state) await this.view.setState(state, { history: false });
		},
	};
	get recorded() { return this.entries.length; }
	async setViewState({ state }: { state: Record<string, unknown> }) {
		const previous = this.view.getState();
		const result = { history: false };
		await this.view.setState(state, result);
		if (result.history && this.view.navigation) this.entries.push(previous);
	}
}

const settle = () => new Promise(resolve => setTimeout(resolve));

function setup() {
	const make = <T extends Screen>(type: new (app: App) => T): T => {
		const screen = new type({} as App);
		screen.modalEl = { hide: vi.fn(), show: vi.fn() } as unknown as HTMLElement;
		return screen;
	};
	const root = make(Screen);
	const leaf = new Leaf();
	const view = new PublishView(leaf as unknown as WorkspaceLeaf, () => root);
	leaf.view = view;
	view.push(root);
	return { view, root, make, leaf };
}

describe("reusing the publish tab", () => {
	it("continues the open screen", () => {
		const { view, root, make } = setup();
		const next = make(Screen);
		view.show(next);
		expect(root.resume).toHaveBeenCalledWith(false);
		expect(root.unmount).not.toHaveBeenCalled();
		expect(next.mount).not.toHaveBeenCalled();
	});

	it("replaces finished screens and explicit file requests", () => {
		for (const fresh of [false, true]) {
			const { view, root, make } = setup();
			root.resumable = false;
			const next = make(Screen);
			next.fresh = fresh;
			view.show(next);
			expect(root.unmount).toHaveBeenCalledOnce();
			expect(next.mount).toHaveBeenCalledOnce();
		}
	});

	it("never interrupts a commit", () => {
		const { view, root, make } = setup();
		root.busy = true;
		const next = make(Screen);
		next.fresh = true;
		view.show(next);
		expect(root.unmount).not.toHaveBeenCalled();
		expect(next.mount).not.toHaveBeenCalled();
	});

	it("opens one overlay above the current screen", () => {
		const { view, root, make } = setup();
		const first = make(Overlay);
		const second = make(Overlay);
		view.show(first);
		view.show(second);
		expect(first.mount).toHaveBeenCalledOnce();
		expect(second.mount).not.toHaveBeenCalled();
		expect(root.unmount).not.toHaveBeenCalled();
	});
});

describe("going back with the Android button", () => {
	it("closes one screen at a time", async () => {
		const { view, root, make, leaf } = setup();
		const review = make(Screen);
		const preview = make(Screen);
		view.push(review);
		view.push(preview);
		await settle();
		expect(leaf.recorded).toBe(2);
		expect(view.navigation).toBe(false);

		await leaf.history.back();
		expect(preview.unmount).toHaveBeenCalledOnce();
		expect(review.unmount).not.toHaveBeenCalled();
		expect(review.modalEl.show).toHaveBeenCalledOnce();

		await leaf.history.back();
		expect(review.unmount).toHaveBeenCalledOnce();
		expect(root.unmount).not.toHaveBeenCalled();
		expect(leaf.recorded).toBe(0);
	});

	it("forgets screens closed from the page", async () => {
		const { view, root, make, leaf } = setup();
		const review = make(Screen);
		view.push(review);
		await settle();
		view.pop(review);
		await settle();
		expect(leaf.recorded).toBe(0);
		expect(review.unmount).toHaveBeenCalledOnce();
		expect(root.unmount).not.toHaveBeenCalled();
	});

	it("ignores screens that no longer exist", async () => {
		const { view, root, make, leaf } = setup();
		await view.setState({ depth: 3 }, { history: false });
		expect(root.unmount).not.toHaveBeenCalled();
		view.push(make(Screen));
		await settle();
		expect(leaf.recorded).toBe(1);
	});
});
