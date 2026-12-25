import { afterEach, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import type GlintPublishPlugin from "../src/main";
import { classifyFiles } from "../src/publish/DiffEngine";
import { PublishReviewModal } from "../src/ui/PublishReviewModal";
import type { PublishView } from "../src/ui/PublishView";

vi.mock("obsidian", () => ({
	ItemView: class {},
	Component: class { load = vi.fn(); unload = vi.fn(); },
	getFrontMatterInfo: (text: string) => ({ contentStart: text.indexOf("# Heading") }),
	MarkdownRenderer: {
		render: async (_app: App, body: string, el: TestElement) => { el.setText(body); },
	},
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

function mount(publish?: () => Promise<void>, items = image, content = "YWJj") {
	const plugin = { api: { getBlob: async () => ({ content }) }, publishUrlFor: () => null };
	const app = { vault: { getFileByPath: () => null, getAbstractFileByPath: () => null } };
	const screen = new PublishReviewModal(app as unknown as App, plugin as unknown as GlintPublishPlugin, repo, items, publish);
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

it("reads a live note without frontmatter and keeps the complete source available", async () => {
	vi.stubGlobal("CSS", { escape: (value: string) => value });
	const source = "---\ntitle: Properties\n---\n# Heading";
	const notes = classifyFiles({
		local: [{ path: "note.md", kind: "note", resolved: "candidate", size: source.length, blobSha: "same" }],
		remote: [{ path: "note.md", blobSha: "same" }],
	}).unchanged;
	const { parent, screen } = mount(undefined, notes, btoa(source));
	await vi.waitFor(() => expect(parent.content).toContain("# Heading"));
	expect(parent.content).not.toContain("title: Properties");
	const findSource = (element: TestElement): TestElement | undefined => {
		if (element.onclick && element.content.trim() === "Source") return element;
		return element.children.map(findSource).find(Boolean);
	};
	findSource(parent)?.onclick?.();
	expect(parent.content).toContain(source);
	screen.onClose();
});

it("opens a changed file on its changes and offers the live version", async () => {
	vi.stubGlobal("CSS", { escape: (value: string) => value });
	const { gitBlobSha } = await import("../src/publish/BlobHash");
	const bytes = new TextEncoder().encode("local line\n");
	const changed = classifyFiles({
		local: [{ path: "style.txt", kind: "attachment", resolved: "candidate", size: bytes.length, blobSha: await gitBlobSha(bytes) }],
		remote: [{ path: "style.txt", blobSha: "live" }],
	}).changed;
	vi.spyOn(await import("../src/site/Customization"), "readLocal").mockResolvedValue(bytes);
	const { parent, screen } = mount(undefined, changed, btoa("live line\n"));
	await vi.waitFor(() => expect(parent.content).toContain("live line"));
	expect(parent.content).toContain("local line");
	expect(parent.content).toContain("Use live version");
	screen.onClose();
});
