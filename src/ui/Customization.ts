import { App, ConfirmationModal, Modal, Notice, Setting } from "obsidian";
import { icon, validateIcon } from "../site/Customization";
import { cssTemplate, jsTemplate } from "../site/Templates";
import { createCodeEditor } from "./CodeEditor";
import { createButton } from "./kit";

function report(error: unknown) {
	new Notice(error instanceof Error ? error.message : String(error));
}

export class CustomizationEditor extends Modal {
	private editor: ReturnType<typeof createCodeEditor> | null = null;

	constructor(app: App, private path: string, private source: string, private saveText: (text: string) => Promise<boolean>) {
		super(app);
		this.modalEl.addClass("glint-settings-dialog");
	}

	onOpen() {
		this.setTitle(this.path);
		const editor = createCodeEditor(this.contentEl.createDiv("glint-asset-editor"), this.path, this.source);
		this.editor = editor;
		const actions = new Setting(this.contentEl).setDesc("Save locally, then select this file when publishing.");
		createButton(actions.controlEl, "Cancel").onclick = () => this.close();
		const save = createButton(actions.controlEl, "Save", { cta: true });
		save.onclick = async () => {
			save.disabled = true;
			try {
				if (await this.saveText(editor.state.sliceDoc())) this.close();
			} catch (error) { report(error); }
			finally { save.disabled = false; }
		};
	}

	onClose() {
		this.editor?.destroy();
		this.editor = null;
	}
}

export async function renderAsset(app: App, setting: Setting, path: string, saved: () => void) {
	try {
		const adapter = app.vault.adapter;
		const exists = await adapter.exists(path);
		const note = path === icon ? "Choose a square PNG." : path === "glint.js"
			? "Only use scripts you trust. They run in visitors’ browsers." : "Edit site colors, typography and layout.";
		setting.setDesc(path + (exists ? " · In vault. " : " · Not created. ") + note);
		if (path !== icon) {
			createButton(setting.controlEl, exists ? "Edit" : "Create").onclick = async () => {
				try {
					const text = exists ? await adapter.read(path) : null;
					new CustomizationEditor(app, path, text ?? (path === "glint.css" ? cssTemplate : jsTemplate), async value => {
						const current = await adapter.exists(path) ? await adapter.read(path) : null;
						if (current !== text) throw new Error("File changed. Reopen it before saving.");
						await adapter.write(path, value);
						saved();
						return true;
					}).open();
				} catch (error) { report(error); }
			};
			return;
		}
		if (exists) setting.controlEl.createEl("img", { attr: {
			src: adapter.getResourcePath(path), alt: "Current site icon", width: "32", height: "32",
		} });
		const picker = setting.controlEl.createEl("input", { attr: { type: "file", accept: "image/png", hidden: "" } });
		createButton(setting.controlEl, "Choose image").onclick = () => picker.click();
		picker.onchange = async () => {
			const file = picker.files?.[0];
			if (!file) return;
			picker.value = "";
			try {
				const bytes = await file.arrayBuffer();
				await validateIcon(new Uint8Array(bytes));
				const write = async () => {
					try {
						await adapter.writeBinary(path, bytes);
						saved();
					} catch (error) { report(error); }
				};
				if (!await adapter.exists(path)) return await write();
				const modal = new ConfirmationModal(app).setTitle("Replace site icon?")
					.setContent("This replaces glint-icon.png in the vault. Publish separately to update the site.");
				modal.addButton(button => button.setButtonText("Replace").setDestructive().onClick(write));
				modal.addCancelButton("Cancel");
				modal.open();
			} catch (error) { report(error); }
		};
	} catch (error) { report(error); }
}
