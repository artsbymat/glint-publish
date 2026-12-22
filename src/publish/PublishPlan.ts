import type { Bucket, DiffItem } from "./DiffEngine";

export function isRemovalBucket(bucket: Bucket): boolean {
	return bucket === "deleted" || bucket === "unchanged";
}

export function publishPlan(items: readonly DiffItem[]) {
	const removals = items.filter(item => isRemovalBucket(item.bucket)).length;
	const uploads = items.length - removals;
	const count = (n: number, name: string) => n + " " + name + (n === 1 ? "" : "s");
	return {
		removals,
		summary: [uploads && count(uploads, "upload"), removals && count(removals, "removal")].filter(Boolean).join(" · "),
		action: !removals ? "Publish " + count(uploads, "file")
			: !uploads ? "Remove " + count(removals, "file") + " from site"
			: "Publish " + uploads + " · Remove " + removals,
		completed: [uploads && uploads + " uploaded", removals && removals + " removed"].filter(Boolean).join(" · "),
	};
}
