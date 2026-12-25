import { expect, it } from "vitest";
import { DeviceFlowError } from "../src/auth/DeviceFlowAuth";
import { GitHubError } from "../src/github/GitHubError";
import { DebugLog, describeError, safeRoute } from "../src/utils/DebugLog";

it("hides owners, repositories, branches and files in API routes", () => {
	expect(safeRoute("/repos/jane/pages/git/trees/abc123?recursive=1")).toBe("/repos/*/*/git/trees/*");
	expect(safeRoute("/repos/jane/site/contents/Private/Diary%20pages.md")).toBe("/repos/*/*/contents/*");
	expect(safeRoute("/repos/jane/site/git/refs/heads/pages/latest")).toBe("/repos/*/*/git/refs/heads/*");
	expect(safeRoute("https://api.github.com/user/installations/42/repositories")).toBe("/user/installations/*/repositories");
});

it("describes errors without the private parts of their messages", () => {
	expect(describeError(new GitHubError(422, "Private/Diary.md was rejected"))).toBe("GitHubError status=422");
	expect(describeError(new DeviceFlowError("access_denied", "jane was denied"))).toBe("DeviceFlowError code=access_denied");
	expect(describeError(Object.assign(new Error("open /home/jane/a.md"), { code: "ENOENT" }))).toBe("Error code=ENOENT");
	expect(describeError(Object.assign(new Error("x"), { code: "jane" }))).toBe("Error");
	expect(describeError(new SyntaxError("Unexpected token in secret text"))).toBe("SyntaxError");
	const type = describeError(new TypeError("Cannot read properties of undefined (reading 'Diary.md')"));
	expect(type).toContain("Cannot read properties of undefined");
	expect(type).not.toContain("Diary");
	expect(describeError(new TypeError("Cannot read properties of null (reading 'size')"))).toContain("'size'");
	const error = new Error("Private");
	error.stack = "Error: Private\n at a (plugin:glint-publish:12:34)\n at b (/home/jane/x.js:1:2)\n at c (plugin:glint-publish:56:7)";
	expect(describeError(error)).toBe("Error at 12:34 < 56:7");
});

it("keeps only the most recent lines", () => {
	const log = new DebugLog();
	for (let index = 0; index < 250; index += 1) log.add("publish started", { uploads: index });
	expect(log.text().split("\n")).toHaveLength(200);
	expect(log.text()).toContain("uploads=249");
	expect(log.text()).not.toContain("uploads=49\n");
});
