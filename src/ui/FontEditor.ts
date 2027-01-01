import { App, FuzzySuggestModal, Modal, Notice, Setting } from "obsidian";
import { GOOGLE_FONT_FAMILIES } from "../site/GoogleFontFamilies";
import { FONT_ROLES, readSiteFonts, updateSiteFonts, usesLocalFonts } from "../site/SiteFonts";
import { createButton } from "./kit";

const DEFAULT_FONT = "Use default";
const FONT_CHOICES = [DEFAULT_FONT, ...GOOGLE_FONT_FAMILIES];

class GoogleFontPicker extends FuzzySuggestModal<string> {
	constructor(app: App, private readonly pick: (family: string) => void) {
		super(app);
		this.setPlaceholder("Search fonts…");
		this.limit = 50;
	}

	getItems(): string[] { return FONT_CHOICES; }
	getItemText(family: string): string { return family; }
	onChooseItem(family: string): void { this.pick(family === DEFAULT_FONT ? "" : family); }
}

export function editFonts(app: App, source: string, save: (text: string) => Promise<boolean>): void {
	const modal = new Modal(app);
	modal.modalEl.addClass("glint-settings-dialog");
	modal.setTitle("Edit fonts");
	const local = usesLocalFonts(source);
	const fonts = readSiteFonts(source);
	for (const role of Object.keys(FONT_ROLES) as (keyof typeof FONT_ROLES)[]) {
		const label = FONT_ROLES[role];
		const setting = new Setting(modal.contentEl).setName(label);
		if (local) {
			setting.addText(input => {
				input.inputEl.setAttribute("aria-label", label);
				input.setPlaceholder(DEFAULT_FONT).setValue(fonts[role]).onChange(value => {
					fonts[role] = value;
				});
			});
		} else {
			setting.setDesc(fonts[role] || DEFAULT_FONT);
			const choose = createButton(setting.controlEl, "Choose font");
			choose.setAttribute("aria-label", `Choose font for ${label.toLowerCase()}`);
			choose.onclick = () => new GoogleFontPicker(app, family => {
				fonts[role] = family;
				setting.setDesc(family || DEFAULT_FONT);
			}).open();
		}
	}
	const button = createButton(modal.contentEl, "Save", { cta: true });
	button.onclick = async () => {
		button.disabled = true;
		try {
			if (await save(updateSiteFonts(source, fonts))) modal.close();
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error));
		} finally {
			button.disabled = false;
		}
	};
	modal.open();
}
