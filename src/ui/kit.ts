import { Notice, ButtonComponent, setIcon, setTooltip } from "obsidian";
import { nextCheckedState } from "../utils/toggle";

export function createButton(
	parent: HTMLElement,
	label: string,
	options: { cta?: boolean; warning?: boolean; icon?: string; tooltip?: string; cls?: string } = {},
): HTMLButtonElement {
	const button = new ButtonComponent(parent).buttonEl;
	button.addClass("glint-button");
	if (options.cta) button.addClass("mod-cta");
	if (options.warning) button.addClass("mod-warning");
	if (options.cls) button.addClass(options.cls);
	if (options.icon) setIcon(button, options.icon);
	if (label) button.createSpan({ text: label });
	if (options.tooltip) setTooltip(button, options.tooltip);
	return button;
}

export function createIconButton(
	parent: HTMLElement,
	icon: string,
	label: string,
	cls = "clickable-icon",
): HTMLButtonElement {
	const button = new ButtonComponent(parent).buttonEl;
	button.addClass(cls);
	button.setAttribute("aria-label", label);
	button.addClass("glint-icon-button");
	setIcon(button, icon);
	setTooltip(button, label);
	return button;
}

export function createBadge(parent: HTMLElement, label: string, kind: string): HTMLElement {
	return parent.createSpan({ cls: `glint-badge glint-badge-${kind}`, text: label });
}

export function externalLink(parent: HTMLElement, label: string, href: string): HTMLAnchorElement {
	const anchor = parent.createEl("a", {
		text: label,
		href,
		attr: { target: "_blank", rel: "noopener noreferrer" },
		cls: "glint-link",
	});
	return anchor;
}

export async function copyText(text: string, done: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(text);
		new Notice(done);
	} catch {
		new Notice("Could not copy. Select the text and copy it manually.");
	}
}

export function openExternal(href: string): void {
	window.open(href, "_blank");
	// The browser can open behind Obsidian, so confirm the click here.
	new Notice("Opened in your browser.");
}

export function checkboxButton(
	parent: HTMLElement,
	checked: boolean,
	partial: boolean,
	label: string,
	onChange: (next: boolean) => void,
	disabled = false,
): HTMLButtonElement {
	const button = parent.createEl("button", {
		cls: "glint-checkbox",
		attr: {
			role: "checkbox",
			"aria-checked": partial ? "mixed" : String(checked),
			"aria-label": label,
		},
	});
	button.toggleClass("is-checked", checked);
	button.toggleClass("is-partial", partial);
	button.disabled = disabled;
	button.addEventListener("click", (event) => {
		event.stopPropagation();
		onChange(nextCheckedState(button.getAttribute("aria-checked")));
	});
	return button;
}

export function progressBar(parent: HTMLElement, ratio: number): HTMLElement {
	const track = parent.createDiv({ cls: "glint-progress-track" });
	const fill = track.createDiv({ cls: "glint-progress-fill" });
	fill.style.width = `${Math.max(0, Math.min(1, ratio)) * 100}%`;
	return track;
}
