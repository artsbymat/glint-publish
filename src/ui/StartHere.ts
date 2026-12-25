import { assets } from "../site/Customization";
import { App, ConfirmationModal, FuzzySuggestModal, Notice, TFile } from "obsidian";
import type GlintPublishPlugin from "../main";
import { resolveSelection } from "../publish/SelectionRules";
import { HOME, inspectNote, ROOT } from "../site/Homepage";
import { isDotPath, isNotePath } from "../utils/paths";

export function homeStatus(plugin: GlintPublishPlugin) {
	const { app } = plugin;
	const paths = app.vault.getMarkdownFiles().filter(file =>
		file.path === ROOT || app.metadataCache.getFileCache(file)?.frontmatter?.permalink === HOME,
	).map(file => file.path);
	const path = paths[0];
	const warning = paths.length > 1 ? "More than one homepage found. Keep only one: " + paths.join(", ")
		: !path ? "Homepage missing. Choose one in Settings."
		: "";
	return { path, warning, conflict: paths.length > 1, root: paths.includes(ROOT) };
}

export function chooseHome(plugin: GlintPublishPlugin, excluded: string[], pick: (path: string) => void) {
	class Picker extends FuzzySuggestModal<TFile> {
		getItems() {
			return this.app.vault.getMarkdownFiles().filter(file => !isDotPath(file.path) &&
				resolveSelection(file.path, this.app.metadataCache.getFileCache(file)?.frontmatter,
					{ included: [], excluded }) !== "excluded");
		}
		getItemText(file: TFile) { return file.path; }
		onChooseItem(file: TFile) { pick(file.path); }
	}
	const picker = new Picker(plugin.app);
	picker.setPlaceholder("Search notes…");
	picker.open();
}

export function confirmHome(app: App, message: string, action: string): Promise<boolean> {
	return new Promise(resolve => {
		const modal = new ConfirmationModal(app).setTitle(action + "?").setContent(message);
		modal.addButton(button => button.setButtonText(action).setCta().onClick(() => resolve(true)));
		modal.addCancelButton();
		const close = modal.onClose.bind(modal);
		modal.onClose = () => { close(); resolve(false); };
		modal.open();
	});
}

export async function prepareHome(plugin: GlintPublishPlugin, path: string, excluded: string[]) {
	const { vault } = plugin.app;
	const file = vault.getFileByPath(path);
	if (!file || file.extension !== "md") throw new Error("Choose a note for the homepage.");
	const before = await vault.read(file);
	const note = inspectNote(before);
	if (resolveSelection(path, note.fields, { included: [], excluded }) === "excluded") {
		throw new Error(path + " is excluded from publishing.");
	}
	const current = typeof note.permalink === "string" ? note.permalink : undefined;
	const prior = plugin.settings.homepage;
	const previous = current === HOME && prior?.path === path ? prior.previous :
		typeof current === "string" && current !== HOME ? current : null;
	const text = path === ROOT || current === HOME ? before : note.change(HOME);
	const save = async (expected: string, value: string) => {
		if (value === expected) return;
		await vault.process(file, data => {
			if (file.path !== path || data !== expected) throw new Error(path + " changed. Review the note again.");
			return value;
		});
	};
	return { path, text, before, current, previous, note, save };
}

export async function initialHome(plugin: GlintPublishPlugin, path: string, excluded: string[], folder: string, action: string) {
	const status = homeStatus(plugin);
	if (status.conflict || (status.path && status.path !== path)) throw new Error(status.warning || "Review the current homepage.");
	const home = await prepareHome(plugin, path, excluded);
	const { vault, metadataCache } = plugin.app;
	const attachments = [];
	for (const target of Object.keys(metadataCache.resolvedLinks[path] ?? {})) {
		const file = vault.getFileByPath(target);
		if (!file || assets.has(target) || isNotePath(target) || isDotPath(target) ||
			resolveSelection(target, undefined, { included: [], excluded }) === "excluded") continue;
		attachments.push({ repoPath: folder + "/" + target, bytes: new Uint8Array(await vault.readBinary(file)) });
	}
	const changes = [attachments.length ? "These files will be online:" : `${path} will be online.`];
	if (attachments.length) changes.push(path, ...attachments.map(item => item.repoPath.slice(folder.length + 1)));
	if (home.text !== home.before) changes.push(`The note gets permalink: /index, so it opens first.` +
		(home.current ? ` This replaces ${String(home.current)}.` : ""));
	if (!await confirmHome(plugin.app, changes.join("\n"), action)) return null;
	return { ...home, attachments };
}

export async function changeHome(plugin: GlintPublishPlugin, path: string, refresh: () => void) {
	try {
		const status = homeStatus(plugin);
		if (status.root || status.conflict || path === status.path) return;
		const excluded = plugin.settings.filters.excluded;
		const previousPath = status.path ?? plugin.settings.homepage?.path;
		const home = await prepareHome(plugin, path, excluded);
		const old = status.path ? await prepareHome(plugin, status.path, []) : null;
		if (old && old.current !== HOME) throw new Error("Homepage changed. Open settings again.");
		const restored = old?.note.change(old.previous);
		const changes = [`Set permalink to /index in ${path}.`];
		if (home.current) changes.push("Replace " + String(home.current) + ".");
		if (old) changes.push(`${old.previous ? "Restore " + old.previous : "Remove permalink"} in ${old.path}.`);
		changes.push("Publish these changes later from Publish changes.");
		if (!await confirmHome(plugin.app, changes.join("\n"), "Change homepage")) return;
		await home.save(home.before, home.text);
		try {
			if (old && restored !== undefined) await old.save(old.before, restored);
		} catch (error) {
			await home.save(home.text, home.before);
			throw error;
		}
		plugin.settings.homepage = { path, previous: home.previous };
		plugin.settings.pendingHome = [...new Set([...(plugin.settings.pendingHome ?? []), ...(previousPath ? [previousPath] : []), path])];
		plugin.invalidateReviewCache();
		await plugin.saveSettings();
		refresh();
	} catch (error) {
		plugin.log.error("homepage change failed", error);
		new Notice(error instanceof Error ? error.message : String(error));
	}
}
