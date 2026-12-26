import { DiffBudget, findItem } from "./DiffEngine";
import { isRemovalBucket } from "./PublishPlan";

export function homepageChanges(budget: DiffBudget, pending: readonly string[] = [], home?: string, conflict = false, first = false) {
	const paths = new Set(pending);
	if (home && paths.size) paths.add(home);
	const target = home && findItem(budget, home);
	const required = [...paths].filter(path => {
		const item = findItem(budget, path);
		return item && item.bucket !== "unchanged";
	});
	const issue = conflict ? "Resolve conflicting homepages in Settings first."
		: !target || target.bucket === "deleted" || target.resolved === "excluded"
			? "Homepage unavailable. Check the homepage and folders in Settings before you publish." : "";
	return {
		paths,
		issue,
		validate(selected: ReadonlySet<string>): string {
			if (!first && ![...paths].some(path => selected.has(path))) return "";
			if (issue) return issue;
			if (home && target && isRemovalBucket(target.bucket) && selected.has(home)) {
				return "Keep the replacement homepage on the site.";
			}
			const missing = required.filter(path => !selected.has(path));
			if (first && missing.length) return "Include your homepage in the first publish: " + missing.join(", ") + ".";
			return missing.length ? "Review homepage changes together. Include " + missing.join(", ") +
				". For missing files, choose Remove from site in the file menu." : "";
		},
	};
}

export function pendingHomepageUploads(budget: DiffBudget, pending: readonly string[] = [], quickPath?: string): string[] {
	if (quickPath && !pending.includes(quickPath)) return [];
	return pending.filter(path => {
		const item = findItem(budget, path);
		return item && (item.bucket === "new" || item.bucket === "changed") && item.resolved !== "excluded";
	});
}
