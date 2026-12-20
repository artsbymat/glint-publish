import { DiffBudget } from "./DiffEngine";
import { RemoteContent } from "../site/RemoteTree";

export interface ReviewCache {
	key: string;
	remote: RemoteContent;
	budget: DiffBudget;
	selected: string[];
	scannedAt: number;
}
