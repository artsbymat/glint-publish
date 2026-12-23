import { assets } from "../site/Customization";
import { DiffBudget, DiffItem, sectionEntries } from "./DiffEngine";
import { isRemovalBucket } from "./PublishPlan";

export class PublishSelection {
	readonly manual: Set<string>;
	private readonly sources = new Map<string, Set<string>>();

	constructor(readonly paths = new Set<string>(), private readonly omitted = new Set<string>()) {
		this.manual = new Set(paths);
	}

	isReferenced(path: string): boolean {
		return this.sources.has(path) && this.paths.has(path);
	}

	set(path: string, selected: boolean): void {
		if (selected) {
			this.manual.add(path);
			this.omitted.delete(path);
			this.paths.add(path);
			return;
		}
		this.manual.delete(path);
		if (this.sources.has(path)) this.omitted.add(path);
		this.paths.delete(path);
		for (const [attachment, sources] of this.sources) {
			if (!sources.delete(path) || sources.size) continue;
			this.sources.delete(attachment);
			if (!this.manual.has(attachment)) this.paths.delete(attachment);
		}
	}

	link(source: string, item: DiffItem): boolean {
		if (assets.has(item.path) || !this.paths.has(source) || isRemovalBucket(item.bucket) || item.resolved === "excluded") return false;
		if (item.kind === "attachment") {
			if (this.omitted.has(item.path)) return false;
			const sources = this.sources.get(item.path) ?? new Set<string>();
			sources.add(source);
			this.sources.set(item.path, sources);
		} else this.manual.add(item.path);
		if (this.paths.has(item.path)) return false;
		this.paths.add(item.path);
		return true;
	}

	refresh(previous: DiffBudget, next: DiffBudget): PublishSelection {
		const result = new PublishSelection(new Set(), new Set(this.omitted));
		const index = (budget: DiffBudget) => new Map(sectionEntries(budget)
			.flatMap(([, items]) => items.map(item => [item.path, item] as const)));
		const prior = index(previous);
		const current = index(next);
		for (const [path, item] of current) {
			if (item.resolved === "included" && item.defaultChecked && !prior.get(path)?.defaultChecked && !this.omitted.has(path) &&
				!isRemovalBucket(item.bucket)) result.set(path, true);
		}
		for (const path of this.manual) {
			const before = prior.get(path);
			const after = current.get(path);
			if (!before || !after) continue;
			if (isRemovalBucket(before.bucket)) {
				if (before.bucket !== after.bucket || before.remoteSha !== after.remoteSha) continue;
			} else if (isRemovalBucket(after.bucket) || after.resolved === "excluded") continue;
			result.set(path, true);
		}
		return result;
	}
}
