import { App, Modal, Notice, Setting } from "obsidian";
import { parse, stringify } from "yaml";
import type { PendingSite } from "../settings";
import { PALETTES } from "../site/ThemePalettes";
import { createButton } from "./kit";

type Preset = keyof typeof PALETTES;
const isPreset = (value: string): value is Preset => Object.hasOwn(PALETTES, value);
const modes = ["lightMode", "darkMode"] as const;
const colors = {
	light: "Background",
	lightgray: "Border",
	gray: "Muted text",
	darkgray: "Body text",
	dark: "Heading",
	secondary: "Accent",
	tertiary: "Hover accent",
	highlight: "Selection",
	textHighlight: "Marked text",
};
type Palette = Record<keyof typeof colors, string>;
type Theme = { name?: string; colors: Record<typeof modes[number], Palette> };

export function editTheme(
	app: App, name: string, source: string | undefined, savedPreset: string | undefined,
	save: (values: PendingSite) => Promise<boolean>,
): void {
	const modal = new Modal(app);
	modal.modalEl.addClass("glint-settings-dialog");
	modal.setTitle("Edit theme");
	let choice = isPreset(name) ? name : "custom";
	let preset: Preset = isPreset(name) ? name : savedPreset && isPreset(savedPreset) ? savedPreset : "default";
	const customName = !isPreset(name) ? name : "glint-publish-custom";
	const theme = (source ? parse(source) as Theme | null : null) ?? parse(PALETTES[preset]) as Theme;
	const reset = (): void => {
		theme.colors = (parse(PALETTES[preset]) as Theme).colors;
	};
	const draw = (): void => {
		const el = modal.contentEl;
		el.empty();
		const presets = Object.fromEntries(Object.keys(PALETTES).map(key => [key, key === "tokyo-night" ? "Tokyo Night" : key.charAt(0).toUpperCase() + key.slice(1)]));
		const themeSetting = new Setting(el).setName("Theme");
		const baseSetting = new Setting(el).setName("Base preset");
		baseSetting.settingEl.toggle(choice === "custom");
		let selectCustom = (): void => undefined;
		themeSetting.addDropdown(dropdown => {
			dropdown.addOptions({ ...presets, custom: "Custom" }).setValue(choice).onChange(value => {
				choice = value;
				if (isPreset(value)) {
					preset = value;
					reset();
				}
				draw();
			});
			selectCustom = () => {
				choice = "custom";
				dropdown.setValue(choice);
				baseSetting.settingEl.show();
			};
		});
		baseSetting.addDropdown(dropdown => dropdown
			.addOptions(presets).setValue(preset).onChange(value => {
				if (!isPreset(value)) return;
				preset = value;
				reset();
				draw();
			}));
		const defaults = (parse(PALETTES[preset]) as Theme).colors;
		theme.colors ??= defaults;
		for (const mode of modes) {
			theme.colors[mode] = { ...defaults[mode], ...theme.colors[mode] };
			new Setting(el).setName(mode === "lightMode" ? "Light mode" : "Dark mode").setHeading();
			for (const key of Object.keys(colors) as (keyof Palette)[]) {
				const setting = new Setting(el).setName(colors[key]);
				const input = setting.controlEl.createEl("input", { type: "color", attr: { "aria-label": colors[key] } });
				const text = setting.controlEl.createEl("input", { type: "text", attr: { "aria-label": colors[key] + " CSS value" } });
				text.value = theme.colors[mode][key];
				const syncPicker = (): void => {
					const hex = text.value.match(/^#([a-f\d]{6})(?:[a-f\d]{2})?$/i);
					const rgb = text.value.match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/i);
					if (hex) input.value = "#" + hex[1];
					else if (rgb) input.value = "#" + rgb.slice(1).map(part => Math.min(255, Number(part)).toString(16).padStart(2, "0")).join("");
				};
				syncPicker();
				input.oninput = () => {
					const alpha = text.value.match(/^#[a-f\d]{6}([a-f\d]{2})$/i)?.[1];
					const rgba = text.value.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/i)?.[1];
					text.value = input.value + (alpha ?? (rgba ? Math.round(Number(rgba) * 255).toString(16).padStart(2, "0") : ""));
					theme.colors[mode][key] = text.value;
					selectCustom();
				};
				text.oninput = () => {
					theme.colors[mode][key] = text.value.trim();
					selectCustom();
					syncPicker();
				};
			}
		}
		createButton(el, "Restore colors").onclick = () => {
			reset();
			draw();
		};
		const button = createButton(el, "Save", { cta: true });
		button.onclick = async () => {
			const custom = choice === "custom";
			if (custom && modes.some(mode => Object.values(theme.colors[mode]).some(value => !CSS.supports("color", value)))) {
				new Notice("Enter a valid CSS color for every field.");
				return;
			}
			button.disabled = true;
			if (await save({
				themeName: custom ? customName : choice,
				customTheme: custom ? stringify({ ...theme, name: customName }) : undefined,
				themePreset: custom ? preset : undefined,
			})) modal.close();
			else button.disabled = false;
		};
	};
	draw();
	modal.open();
}
