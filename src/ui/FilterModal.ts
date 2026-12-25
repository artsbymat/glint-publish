import { PublishScreen } from "./PublishView";
import { App, TFolder, setIcon } from "obsidian";
import type GlintPublishPlugin from "../main";
import { normalizeFolder } from "../settings";
import { isDotPath } from "../utils/paths";
import { createButton } from "./kit";

type FilterTab = "included" | "excluded";

export class FilterModal extends PublishScreen {
	private search = "";
	private included: string[];
	private excluded: string[];

	constructor(
		app: App,
		private readonly plugin: GlintPublishPlugin,
		private readonly onSave?: () => void,
		private tab: FilterTab = "included",
		private readonly ignored: string[] = [],
	) {
		super(app);
		this.included = [...plugin.settings.filters.included];
		this.excluded = [...plugin.settings.filters.excluded];
	}

	get isOverlay(): boolean { return true; }

	onOpen(): void {
		this.modalEl.addClass("glint-filter-modal");
		this.titleEl.setText("Publish filters");
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private folders(): string[] {
		const { vault } = this.app;
		const folders: string[] = [];
		const stack = [vault.getRoot()];
		while (stack.length > 0) {
			const parent = stack.pop();
			for (const child of parent?.children ?? []) {
				if (!(child instanceof TFolder) || child.path === vault.configDir || isDotPath(child.path)) continue;
				folders.push(normalizeFolder(child.path));
				stack.push(child);
			}
		}
		return folders.sort((a, b) => a.localeCompare(b));
	}

	private render(): void {
		const el = this.contentEl;
		el.empty();
		el.createEl("p", {
			cls: "glint-muted",
			text: "Drafts, publish: false and excluded folders take priority. Included folders and publish: true select new notes by default.",
		});
		if (this.ignored.length) el.createEl("p", {
			cls: "glint-muted", text: "Glint build ignores: " + this.ignored.join(", "),
		});
		const tabs = el.createDiv({ cls: "glint-tabs", attr: { role: "tablist" } });
		for (const value of ["included", "excluded"] as FilterTab[]) {
			const label = value === "included" ? "Included folders" : "Excluded folders";
			const button = createButton(tabs, label, { cls: "glint-tab", cta: this.tab === value });
			button.setAttribute("role", "tab");
			button.setAttribute("aria-selected", String(this.tab === value));
			button.addEventListener("click", () => {
				this.tab = value;
				this.render();
			});
		}
		const search = el.createEl("input", {
			cls: "glint-input",
			attr: { type: "search", placeholder: "Search vault folders…", "aria-label": "Search vault folders" },
		});
		search.value = this.search;
		search.addEventListener("input", () => {
			this.search = search.value;
			this.renderList(list);
		});

		const list = el.createDiv({ cls: "glint-folder-picker" });
		this.renderList(list);

		const footer = el.createDiv({ cls: "glint-dialog-footer" });
		const cancel = createButton(footer, "Cancel");
		cancel.addEventListener("click", () => this.close());
		const save = createButton(footer, "Save filters", { cta: true });
		save.addEventListener("click", () => {
			const previous = this.plugin.settings.filters;
			const excluded = sortUnique(this.excluded);
			this.plugin.settings.filters = {
				included: sortUnique(this.included),
				excluded,
				excludedOverridden:
					excluded.join("\n") !== previous.excluded.join("\n") ||
					previous.excludedOverridden === true,
			};
			void this.plugin.saveSettings();
			this.onSave?.();
			this.close();
		});
	}

	private renderList(list: HTMLElement): void {
		list.empty();
		const active = this.tab === "included" ? this.included : this.excluded;
		const other = this.tab === "included" ? this.excluded : this.included;
		const query = this.search.trim().toLowerCase();
		const folders = this.folders().filter((folder) => !query || folder.toLowerCase().includes(query));
		if (folders.length === 0) {
			list.createEl("p", { cls: "glint-muted", text: "No matching folders." });
			return;
		}
		for (const folder of folders) {
			const row = list.createDiv({ cls: "glint-folder-row" });
			const checkbox = row.createEl("input", {
				attr: { type: "checkbox", "aria-label": `Toggle ${folder}` },
			});
			const selected = active.includes(folder);
			checkbox.checked = selected;
			checkbox.disabled = other.includes(folder);
			checkbox.addEventListener("change", () => {
				if (checkbox.checked) {
					if (!active.includes(folder)) active.push(folder);
				} else {
					const index = active.indexOf(folder);
					if (index >= 0) active.splice(index, 1);
				}
				this.renderList(list);
			});
			const name = row.createSpan({ cls: "glint-folder-name", text: folder });
			if (other.includes(folder)) {
				name.createSpan({
					cls: "glint-folder-note",
					text: this.tab === "included" ? " (excluded)" : " (included)",
				});
			} else if (selected) {
				row.createSpan({
					cls: `glint-badge glint-badge-${this.tab === "included" ? "new" : "deleted"}`,
					text: this.tab === "included" ? "Included" : "Excluded",
				});
			}
			setIcon(row.createSpan({ cls: "glint-folder-icon" }), "folder");
		}
	}
}

function sortUnique(values: string[]): string[] {
	return [...new Set(values.map(normalizeFolder).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
