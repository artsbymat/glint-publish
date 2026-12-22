import { afterEach, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import type GlintPublishPlugin from "../src/main";
import { classifyFiles } from "../src/publish/DiffEngine";
import { PublishReviewModal } from "../src/ui/PublishReviewModal";
import type { PublishView } from "../src/ui/PublishView";

vi.mock("obsidian", () => ({
	ItemView: class {},
	setIcon: vi.fn(),
	setTooltip: vi.fn(),
	ButtonComponent: class {
		buttonEl: TestElement;
		constructor(parent: TestElement) { this.buttonEl = parent.createDiv(); }
	},
}));

class TestElement {
	children: TestElement[] = [];
	text = "";
	onclick?: () => void;
	get content(): string {
		return [this.text, ...this.children.map(child => child.content)].join(" ");
	}
	createDiv(options?: { text?: string }) {
		const child = new TestElement();
		child.text = options?.text ?? "";
		this.children.push(child);
		return child;
	}
	createSpan = this.createDiv;
	createEl(_tag: string, options?: { text?: string }) { return this.createDiv(options); }
	empty() { this.children = []; }
	setText(text: string) { this.text = text; }
	addClass = vi.fn();
	prepend = vi.fn();
	setAttribute = vi.fn();
	addEventListener = vi.fn();
	querySelector = vi.fn();
}

const repo = { owner: "owner", name: "site", branch: "main", contentFolder: "notes" };
const image = classifyFiles({
	local: [{ path: "photo.png", kind: "attachment", resolved: "candidate", size: 3, blobSha: "same" }],
	remote: [{ path: "photo.png", blobSha: "same" }],
}).unchanged;

function mount(publish?: () => Promise<void>) {
	const plugin = { api: { getBlob: async () => ({ content: "YWJj" }) } };
	const screen = new PublishReviewModal({} as App, plugin as unknown as GlintPublishPlugin, repo, image, publish);
	const parent = new TestElement();
	screen.mount({} as PublishView, parent as unknown as HTMLElement);
	return { screen, parent };
}

afterEach(() => vi.unstubAllGlobals());

it("shows the destination and removal action on mobile before confirmation", () => {
	const publish = vi.fn();
	const { parent, screen } = mount(publish);
	expect(parent.content).toContain("owner/site · main · notes/");
	expect(parent.content).toContain("Remove 1 file from site");
	expect(parent.content).toContain("Local files stay in your vault");
	expect(publish).not.toHaveBeenCalled();
	screen.onClose();
});

it("shows a live image without a removal warning in mobile preview", async () => {
	vi.stubGlobal("CSS", { escape: (value: string) => value });
	const { parent, screen } = mount();
	await vi.waitFor(() => expect(parent.content).toContain("Live on GitHub"));
	expect(parent.content).not.toMatch(/remov|delete|missing locally/i);
	screen.onClose();
});
