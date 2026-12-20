import { parseDocument } from "yaml";
import { describe, expect, it } from "vitest";
import {
	buildConfigYaml,
	buildDeployWorkflow,
	buildGitignore,
	buildSiteScript,
	ignorePatternFolders,
	readConfigValues,
	setupFiles,
	updateConfigText,
} from "../src/site/GlintProject";

const values = { pageTitle: "My notes", baseUrl: "owner.github.io/notes", explicitPublish: false };

describe("glint.config.yaml", () => {
	it("writes Glint's full default configuration", () => {
		const yaml = buildConfigYaml(values, "vault-config");
		expect(readConfigValues(yaml)).toEqual({
			...values,
			ignorePatterns: ["private", "templates", "vault-config"],
		});
		const parsed = parseDocument(yaml).toJS() as {
			configuration: Record<string, unknown>;
			plugins: Record<string, unknown>;
			layout: unknown;
		};
		expect(parsed.configuration.pageTitle).toBe(values.pageTitle);
		expect(parsed.configuration.baseUrl).toBe(values.baseUrl);
		expect(parsed.configuration.theme).toEqual({
			fontOrigin: "googleFonts",
			cdnCaching: true,
			typography: {
				header: "Plus Jakarta Sans",
				body: "Inter",
				code: "JetBrains Mono",
			},
			name: "default",
		});
		expect(parsed.configuration.ignorePatterns).toEqual(["private", "templates", "vault-config"]);
		expect(parsed.configuration.contentIndex).toEqual({
			enableSiteMap: true,
			enableRSS: true,
		});
		expect(parsed.plugins.explorer).toEqual({
			enabled: true,
			layout: { position: "left", priority: 50 },
		});
		expect(parsed.layout).toEqual({
			groups: { toolbar: { priority: 25, direction: "row", gap: "0.5rem" } },
		});
	});

	it("updates only the managed keys and keeps comments", () => {
		const source = [
			"# Site configuration",
			"configuration:",
			"  pageTitle: Old title",
			"  baseUrl: old.example.com",
			"  locale: id-ID",
			"plugins:",
			"  explicit-publish: true",
			"  search: true",
			"",
		].join("\n");
		const updated = updateConfigText(source, {
			pageTitle: "New title",
			baseUrl: "new.example.com",
			disableExplicitPublish: true,
		});
		expect(updated).toContain("# Site configuration");
		expect(updated).toContain("locale: id-ID");
		expect(updated).toContain("pageTitle: New title");
		expect(updated).toContain("baseUrl: new.example.com");
		expect(readConfigValues(updated)).toEqual({
			pageTitle: "New title",
			baseUrl: "new.example.com",
			explicitPublish: false,
			ignorePatterns: [],
		});
	});

	it.each([
		"  explicit-publish: { enabled: true, options: { keep: true } }",
		"  - source: '@quartz-community/explicit-publish'\n    enabled: true\n    options: { keep: true }",
	])("disables explicit publish while preserving settings in %s", (plugins) => {
		const yaml = `configuration: { pageTitle: Site, baseUrl: example.com }\nplugins:\n${plugins}\nlayout: { custom: true }\n`;
		expect(readConfigValues(yaml)?.explicitPublish).toBe(true);
		const updated = updateConfigText(yaml, { ...values, disableExplicitPublish: true });
		expect(readConfigValues(updated)?.explicitPublish).toBe(false);
		expect(updated).toContain("keep: true");
		expect(updated).toContain("custom: true");
	});

	it("rejects invalid YAML", () => {
		expect(readConfigValues("configuration: [")).toBeNull();
		expect(() =>
			updateConfigText("configuration: [", { pageTitle: "a", baseUrl: "b.c" }),
		).toThrow(/valid YAML/);
	});
});

describe("setup templates", () => {
	it("pins the build script to a release and verifies checksums", () => {
		const script = buildSiteScript();
		expect(script).toContain("version=\"${GLINT_VERSION:-v0.1.7}\"");
		expect(script).toContain("sha256sum --check");
		expect(script).toContain('glint" build');
	});

	it("builds a deploy workflow for the branch and content folder", () => {
		const workflow = buildDeployWorkflow("main", "content");
		expect(workflow).toContain("branches: [\"main\"]");
		expect(workflow).toContain("bash scripts/build-site.sh -d 'content'");
		expect(workflow).toContain("actions/deploy-pages@v5");
		expect(workflow).toContain("path: public");
	});

	it("restores and saves the incremental snapshot around the build", () => {
		const workflow = parseDocument(buildDeployWorkflow("publish", "notes")).toJS();
		const steps = workflow.jobs.pages.steps;
		const restore = steps.findIndex((step: { uses?: string }) => step.uses === "actions/cache/restore@v6");
		const build = steps.findIndex((step: { run?: string }) => step.run?.startsWith("bash scripts/build-site.sh"));
		const save = steps.findIndex((step: { uses?: string }) => step.uses === "actions/cache/save@v6");
		expect(restore).toBeGreaterThanOrEqual(0);
		expect(build).toBeGreaterThan(restore);
		expect(save).toBeGreaterThan(build);
		expect(steps[restore].with.path).toBe(".glint-cache");
		expect(steps[restore].with.key).toContain(steps[restore].with["restore-keys"]);
		expect(steps[restore].with.key).toContain("${{ github.run_attempt }}");
		expect(steps[build].run).toBe("bash scripts/build-site.sh -d 'notes' --cache-dir .glint-cache");
		expect(steps[save].with.key).toBe("${{ steps.glint-cache.outputs.cache-primary-key }}");
		expect(steps[save].if).toContain(".glint-cache/current.json");
		expect(buildGitignore()).toContain(".glint-cache/");
		expect(buildDeployWorkflow("publish", "notes", false)).not.toContain(".glint-cache");
	});

	it("quotes content folders with spaces and quotes", () => {
		const workflow = buildDeployWorkflow("main", "my notes' site");
		expect(workflow).toContain("-d 'my notes'\\'' site'");
	});

	it("lists every setup file exactly once", () => {
		const files = setupFiles(values, "main", "content");
		expect(files.map((file) => file.path)).toEqual([
			"glint.config.yaml",
			"scripts/build-site.sh",
			".github/workflows/deploy.yml",
			".gitignore",
		]);
	});
});

describe("ignorePatterns", () => {
	it("reads the ignore list back from a config", () => {
		const yaml = buildConfigYaml(values, "vault-config");
		expect(readConfigValues(yaml)?.ignorePatterns).toEqual(["private", "templates", "vault-config"]);
	});

	it("treats a missing list as empty", () => {
		const values = readConfigValues("configuration:\n  pageTitle: Notes\n");
		expect(values?.ignorePatterns).toEqual([]);
	});

	it("maps plain folder names onto excluded folders", () => {
		expect(ignorePatternFolders(["private", "templates"])).toEqual(["private", "templates"]);
		expect(ignorePatternFolders(["./private/", "archive/2024"])).toEqual(["archive/2024", "private"]);
	});

	it("skips negations, globs, hidden folders, and duplicates", () => {
		expect(ignorePatternFolders(["private", "private", "!keep", "*.tmp", ".obsidian", ""])).toEqual([
			"private",
		]);
	});
});
