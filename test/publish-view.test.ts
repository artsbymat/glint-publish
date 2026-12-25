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

function setup() {
	const make = <T extends Screen>(type: new (app: App) => T): T => {
		const screen = new type({} as App);
		screen.modalEl = { hide: vi.fn(), show: vi.fn() } as unknown as HTMLElement;
		return screen;
	};
	const root = make(Screen);
	const view = new PublishView({} as WorkspaceLeaf, () => root);
	view.push(root);
	return { view, root, make };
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
