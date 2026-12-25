import { PublishScreen } from "./PublishView";
import { App, TFolder, setIcon } from "obsidian";
import type GlintPublishPlugin from "../main";
import { normalizeFolder } from "../settings";
import { isDotPath, isInFolder } from "../utils/paths";
import { checkboxButton, createButton } from "./kit";

const MAX_MATCHES = 200;

type FilterTab = "included" | "excluded";

export class FilterModal extends PublishScreen {
	private search = "";
	private readonly expanded = new Set<string>();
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
		for (const folder of [...this.included, ...this.excluded]) this.expandParents(folder);
	}

	private expandParents(folder: string): void {
		for (let at = folder.lastIndexOf("/"); at > 0; at = folder.lastIndexOf("/", at - 1)) this.expanded.add(folder.slice(0, at));
	}

	get isOverlay(): boolean { return true; }

	onOpen(): void {
		this.modalEl.addClass("glint-filter-modal");
		this.titleEl.setText("Folders");
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private subfolders(parent: TFolder): TFolder[] {
		return parent.children
			.filter((child): child is TFolder => child instanceof TFolder && child.path !== this.app.vault.configDir && !isDotPath(child.path))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	private render(): void {
		const el = this.contentEl;
		el.empty();
		const tabs = el.createDiv({ cls: "glint-tabs", attr: { role: "tablist" } });
		for (const value of ["included", "excluded"] as FilterTab[]) {
			const button = createButton(tabs, value === "included" ? "Included" : "Excluded", { cls: "glint-tab", cta: this.tab === value });
			button.setAttribute("role", "tab");
			button.setAttribute("aria-selected", String(this.tab === value));
			button.addEventListener("click", () => {
				this.tab = value;
				this.render();
			});
		}
		el.createEl("p", {
			cls: "glint-muted glint-folder-hint",
			text: this.tab === "included"
				? "New notes here are selected for you. Drafts and notes with publish: false are not."
				: "Files here are left out, even with publish: true." +
					(this.ignored.length ? ` Your site also leaves out: ${this.ignored.join(", ")}.` : ""),
		});
		const search = el.createEl("input", {
			cls: "glint-input",
			attr: { type: "search", placeholder: "Search folders…", "aria-label": "Search folders" },
		});
		search.value = this.search;
		search.addEventListener("input", () => {
			this.search = search.value;
			this.renderList(list);
		});

		const list = el.createDiv({ cls: "glint-folder-picker" });
		this.renderList(list);

		const footer = el.createDiv({ cls: "glint-dialog-footer" });
		createButton(footer, "Cancel").onclick = () => this.close();
		createButton(footer, "Save", { cta: true }).onclick = () => {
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
		};
	}

	/** Paths to show for the current search with their parents, or null to show every folder. */
	private matches(): { paths: Set<string>; more: boolean } | null {
		const query = this.search.trim().toLowerCase();
		if (!query) return null;
		const paths = new Set<string>();
		let count = 0;
		const stack = [this.app.vault.getRoot()];
		for (let parent = stack.pop(); parent; parent = stack.pop()) {
			for (const child of this.subfolders(parent)) {
				stack.push(child);
				if (!child.path.toLowerCase().includes(query)) continue;
				if (++count > MAX_MATCHES) return { paths, more: true };
				for (let folder: TFolder | null = child; folder && !folder.isRoot(); folder = folder.parent) paths.add(folder.path);
			}
		}
		return { paths, more: false };
	}

	private renderList(list: HTMLElement): void {
		const scroll = list.scrollTop;
		list.empty();
		const matches = this.matches();
		this.renderFolders(list, list, this.app.vault.getRoot(), 0, matches?.paths ?? null);
		if (!list.childElementCount) list.createEl("p", { cls: "glint-muted glint-folder-empty", text: "No matching folders." });
		if (matches?.more) list.createEl("p", { cls: "glint-muted glint-folder-empty", text: "Keep typing to see more folders." });
		list.scrollTop = scroll;
	}

	private renderFolders(list: HTMLElement, parent: HTMLElement, root: TFolder, depth: number, matches: Set<string> | null): void {
		const active = this.tab === "included" ? this.included : this.excluded;
		for (const folder of this.subfolders(root)) {
			if (matches && !matches.has(folder.path)) continue;
			const path = normalizeFolder(folder.path);
			const children = this.subfolders(folder);
			const open = matches ? children.some(child => matches.has(child.path)) : this.expanded.has(path);
			const selected = active.includes(path);
			// A folder also covers everything inside it.
			const inherited = active.some(value => value !== path && isInFolder(path, value));
			const blocked = this.tab === "included" ? this.excluded.some(value => isInFolder(path, value)) : this.included.includes(path);
			const partial = !selected && !inherited && active.some(value => isInFolder(value, path));

			const row = parent.createDiv({ cls: "glint-folder-row glint-tree-row" });
			row.style.setProperty("--glint-row-indent", `${depth * 16}px`);
			const caret = row.createSpan({ cls: "glint-tree-caret" });
			setIcon(caret, open ? "chevron-down" : "chevron-right");
			setIcon(row.createSpan({ cls: "glint-folder-label" }), "folder");
			row.createSpan({ cls: "glint-row-name", text: folder.name });
			if (blocked) row.createSpan({ cls: "glint-folder-count", text: this.tab === "included" ? "Excluded" : "Included" });

			const refocus = (selector: string): void => {
				this.renderList(list);
				list.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]${selector}`)?.focus();
			};
			const checkbox = checkboxButton(row, selected || inherited, partial, `Select ${path}`, (next) => {
				if (next) active.push(path);
				else active.splice(active.indexOf(path), 1);
				refocus(" > .glint-checkbox");
			});
			checkbox.disabled = blocked || inherited;
			row.dataset.path = path;

			if (!children.length) {
				caret.addClass("is-empty");
				row.addEventListener("click", () => checkbox.click());
				continue;
			}
			row.setAttrs({ role: "button", tabindex: "0", "aria-expanded": String(open) });
			const toggle = (): void => {
				if (matches) return;
				if (open) this.expanded.delete(path);
				else this.expanded.add(path);
				refocus("");
			};
			row.addEventListener("click", toggle);
			row.addEventListener("keydown", (event) => {
				if (event.target !== row || (event.key !== "Enter" && event.key !== " ")) return;
				event.preventDefault();
				toggle();
			});
			if (!open) continue;
			const branch = parent.createDiv({ cls: "glint-tree-branch" });
			branch.style.setProperty("--glint-row-indent", `${depth * 16}px`);
			this.renderFolders(list, branch, folder, depth + 1, matches);
		}
	}
}

function sortUnique(values: string[]): string[] {
	return [...new Set(values.map(normalizeFolder).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
