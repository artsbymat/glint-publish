import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { cssLanguage } from "@codemirror/lang-css";
import { javascriptLanguage } from "@codemirror/lang-javascript";
import { yamlLanguage } from "@codemirror/lang-yaml";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";

/** Uses the theme's own code colors, so light, dark and community themes all match. */
const colors = HighlightStyle.define([
	{ tag: tags.comment, color: "var(--code-comment)" },
	{ tag: [tags.keyword, tags.modifier], color: "var(--code-keyword)" },
	{ tag: [tags.string, tags.special(tags.string)], color: "var(--code-string)" },
	{ tag: [tags.number, tags.bool, tags.atom, tags.null, tags.color, tags.unit], color: "var(--code-value)" },
	{ tag: tags.propertyName, color: "var(--code-property)" },
	{ tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.className], color: "var(--code-function)" },
	{ tag: tags.tagName, color: "var(--code-tag)" },
	{ tag: tags.operator, color: "var(--code-operator)" },
]);

const yamlColors = HighlightStyle.define([
	{ tag: tags.content, color: "var(--code-string)" },
], { scope: yamlLanguage });

const languages = new Map([
	["css", cssLanguage],
	["js", javascriptLanguage],
	["yaml", yamlLanguage],
	["yml", yamlLanguage],
]);

export function createCodeEditor(parent: HTMLElement, path: string, doc: string): EditorView {
	// Tab is left to the browser, so keyboard users can still reach the buttons.
	return new EditorView({
		parent,
		// Settings can live in a separate window, which needs its own styles.
		root: parent.ownerDocument,
		doc,
		extensions: [
			lineNumbers(),
			history(),
			indentOnInput(),
			bracketMatching(),
			languages.get(path.slice(path.lastIndexOf(".") + 1)) ?? [],
			syntaxHighlighting(colors),
			syntaxHighlighting(yamlColors),
			keymap.of([...defaultKeymap, ...historyKeymap]),
			EditorView.lineWrapping,
			EditorView.contentAttributes.of({ "aria-label": path }),
		],
	});
}
