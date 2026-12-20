import { isInFolder } from "../utils/paths";
import { FilterSettings } from "../settings";

export type ResolvedSelection = "included" | "excluded" | "candidate";

export interface Frontmatter {
	[key: string]: unknown;
}

export function isTruthyFlag(value: unknown): boolean {
	if (value === true) return true;
	if (typeof value === "string") {
		const normalized = value.trim().toLowerCase();
		return normalized === "true" || normalized === "yes" || normalized === "1";
	}
	return false;
}

export function frontmatterDecision(frontmatter: Frontmatter | undefined): ResolvedSelection | null {
	if (!frontmatter) return null;
	if (frontmatter.publish === false || frontmatter.publish === "false" || isTruthyFlag(frontmatter.draft)) return "excluded";
	if (isTruthyFlag(frontmatter.publish)) return "included";
	return null;
}

export function resolveSelection(
	path: string,
	frontmatter: Frontmatter | undefined,
	filters: FilterSettings,
): ResolvedSelection {
	const fromFrontmatter = frontmatterDecision(frontmatter);
	if (fromFrontmatter === "excluded") return "excluded";
	if (filters.excluded.some((folder) => isInFolder(path, folder))) return "excluded";
	if (fromFrontmatter) return fromFrontmatter;
	if (filters.included.some((folder) => isInFolder(path, folder))) return "included";
	return "candidate";
}
