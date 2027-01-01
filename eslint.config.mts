import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { defineConfig, globalIgnores, type Config } from "eslint/config";

export default defineConfig(
	globalIgnores([
		"node_modules",
		"docs",
		"examples",
		"main.js",
		"esbuild.config.mjs",
		"version-bump.mjs",
		"update-google-fonts.mjs",
		"*.figcraft",
		"test",
	]),
	{
		languageOptions: {
			globals: {
				...globals.browser,
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.mts", "vitest.config.ts"],
				},
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
	...(obsidianmd.configs.recommended as Config[]),
	{
		linterOptions: {
			reportUnusedDisableDirectives: "off",
		},
		rules: {
			"no-empty": ["error", { allowEmptyCatch: true }],
			"obsidianmd/ui/sentence-case": [
				"error",
				{
					acronyms: [
						"API",
						"CI",
						"CLI",
						"CSS",
						"HTTP",
						"HTTPS",
						"ID",
						"JSON",
						"SHA",
						"UI",
						"URL",
						"YAML",
					],
					brands: [
						"Bases",
						"Canvas",
						"GitHub",
						"GitHub Pages",
						"Glint",
						"Glint Publish",
						"IndexedDB",
						"Obsidian",
						"SecretStorage",
						"github.com",
					],
				},
			],
		},
	},
	{
		files: ["src/**/*.ts"],
		rules: {
			// The community plugin review checks this too.
			"@typescript-eslint/no-require-imports": "error",
		},
	},
	{
		files: ["vitest.config.ts"],
		rules: {
			"import/no-nodejs-modules": "off",
			"obsidianmd/no-nodejs-modules": "off",
		},
	},
);
