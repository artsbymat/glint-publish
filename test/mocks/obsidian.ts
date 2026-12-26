export function normalizePath(path: string): string {
	return path
		.replace(/\\/g, "/")
		.replace(/\/+/g, "/")
		.replace(/^\/|\/$/g, "");
}

export const Platform = {
	isDesktopApp: false,
	isMobile: true,
};

export function requestUrl(): never {
	throw new Error("requestUrl is not available in unit tests.");
}

export class ItemView {
	contentEl = {};
	navigation = false;
	constructor(readonly leaf: unknown) {}
	getState(): Record<string, unknown> { return {}; }
	async setState(): Promise<void> {}
}

export class Modal {}

export class Notice {}
