import type { Bucket, DiffItem } from "../publish/DiffEngine";

export interface FolderNode {
	name: string;
	path: string;
	children: Map<string, FolderNode>;
	files: DiffItem[];
	total?: number;
	selectedCount?: number;
}

export class PublishFileTree {
	private normalSections = new Set<Bucket>();
	private normalFolders = new Set<string>();
	private searchSections = new Set<Bucket>();
	private searchFolders = new Set<string>();

	private only: Set<string> | null = null;

	get selectedOnly(): boolean {
		return this.only !== null;
	}

	get filtered(): boolean {
		return this.selectedOnly || Boolean(this.search.trim());
	}

	get collapsed() {
		return this.filtered ? this.searchSections : this.normalSections;
	}

	get collapsedFolders() {
		return this.filtered ? this.searchFolders : this.normalFolders;
	}

	folderKey(bucket: Bucket, path: string): string {
		return `${bucket}:${path}`;
	}
	search = "";

	setSearch(query: string): void {
		this.search = query;
		this.searchSections.clear();
		this.searchFolders.clear();
	}

	setSelectedOnly(on: boolean): void {
		this.only = on ? new Set() : null;
		this.searchSections.clear();
		this.searchFolders.clear();
	}

	/** Adds to the selected-only view. Deselected files stay listed so a choice can be undone. */
	keepSelected(paths: ReadonlySet<string>): void {
		if (this.only) for (const path of paths) this.only.add(path);
	}

	*folderKeys(bucket: Bucket, path: string): Generator<string> {
		let folder = "";
		for (const part of path.split("/").slice(0, -1)) {
			folder = folder ? folder + "/" + part : part;
			yield this.folderKey(bucket, folder);
		}
	}

	filterItems(items: DiffItem[]): DiffItem[] {
		const query = this.search.trim().toLowerCase();
		const only = this.only;
		if (!query && !only) return items;
		return items.filter(
			(item) => (!only || only.has(item.path)) && item.path.toLowerCase().includes(query),
		);
	}
}

export function updateCheckbox(button: HTMLButtonElement, selected: number, total: number): void {
	const all = total > 0 && selected === total;
	const partial = selected > 0 && !all;
	button.toggleClass("is-checked", all);
	button.toggleClass("is-partial", partial);
	button.setAttribute("aria-checked", partial ? "mixed" : String(all));
}

export function buildTree(items: DiffItem[]): FolderNode {
	const root: FolderNode = { name: "", path: "", children: new Map(), files: [] };
	for (const item of items) {
		const parts = item.path.split("/");
		let current = root;
		for (let index = 0; index < parts.length - 1; index += 1) {
			const part = parts[index];
			if (!part) continue;
			const path = current.path ? `${current.path}/${part}` : part;
			let child = current.children.get(part);
			if (!child) {
				child = { name: part, path, children: new Map(), files: [] };
				current.children.set(part, child);
			}
			current = child;
		}
		current.files.push(item);
	}
	return root;
}

export function collectPaths(node: FolderNode): string[] {
	const paths = node.files.map((item) => item.path);
	for (const child of node.children.values()) paths.push(...collectPaths(child));
	return paths;
}

export function tallyTree(node: FolderNode, selected: ReadonlySet<string>): { total: number; selected: number } {
	let total = node.files.length;
	let picked = 0;
	for (const item of node.files) {
		if (selected.has(item.path)) picked += 1;
	}
	for (const child of node.children.values()) {
		const counts = tallyTree(child, selected);
		total += counts.total;
		picked += counts.selected;
	}
	node.total = total;
	node.selectedCount = picked;
	return { total, selected: picked };
}
