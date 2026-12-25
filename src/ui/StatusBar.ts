import { setIcon, setTooltip } from "obsidian";

export type StatusKind = "muted" | "ready" | "busy" | "success" | "error";

export class StatusBarView {
	private readonly iconEl: HTMLElement;
	private readonly labelEl: HTMLElement;
	private currentTooltip = "Glint Publish";
	private currentKind: StatusKind = "muted";

	constructor(
		private readonly el: HTMLElement,
		onActivate: () => void,
	) {
		el.addClass("glint-status-bar", "mod-clickable");
		el.setAttribute("role", "button");
		el.tabIndex = 0;
		el.addEventListener("click", onActivate);
		el.addEventListener("keydown", (event) => {
			if (event.key === "Enter" || event.key === " ") {
				event.preventDefault();
				onActivate();
			}
		});
		this.iconEl = el.createSpan({ cls: "status-bar-item-icon" });
		this.labelEl = el.createSpan({ cls: "glint-status-label" });
		this.set("muted", "cloud-upload", "Glint", "Publish notes to your Glint site");
	}

	set(kind: StatusKind, icon: string, label: string, tooltip: string): void {
		if (
			kind === this.currentKind &&
			icon === this.lastIcon &&
			label === this.lastLabel &&
			tooltip === this.currentTooltip
		) {
			return;
		}
		this.el.removeClass(`is-${this.currentKind}`);
		this.currentKind = kind;
		this.el.addClass(`is-${kind}`);
		setIcon(this.iconEl, icon);
		this.labelEl.setText(label);
		this.el.setAttribute("aria-label", tooltip);
		this.currentTooltip = tooltip;
		this.lastIcon = icon;
		this.lastLabel = label;
		setTooltip(this.el, tooltip);
	}

	private lastIcon = "";
	private lastLabel = "";
}
