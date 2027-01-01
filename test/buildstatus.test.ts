import { describe, expect, it, vi } from "vitest";
import { BuildWatcher, buildPhaseLabel, failedBuildStep, mapRun } from "../src/publish/BuildStatus";
import type { GitHubApi, GitHubWorkflowRun } from "../src/github/GitHubApi";

function run(overrides: Partial<GitHubWorkflowRun>): GitHubWorkflowRun {
	return {
		id: 1,
		status: "queued",
		conclusion: null,
		html_url: "https://github.com/owner/repo/actions/runs/1",
		...overrides,
	};
}

describe("workflow run mapping", () => {
	it("maps every terminal conclusion", () => {
		expect(mapRun(run({ status: "completed", conclusion: "success" })).phase).toBe("success");
		expect(mapRun(run({ status: "completed", conclusion: "failure" })).phase).toBe("failure");
		expect(mapRun(run({ status: "completed", conclusion: "skipped" })).phase).toBe("cancelled");
		expect(mapRun(run({ status: "completed", conclusion: "cancelled" })).phase).toBe("cancelled");
	});

	it("maps in-progress and queued runs", () => {
		expect(mapRun(run({ status: "in_progress" })).phase).toBe("in_progress");
		expect(mapRun(run({ status: "queued" })).phase).toBe("queued");
	});

	it("keeps the run for links and labels", () => {
		const state = mapRun(run({ status: "in_progress", run_number: 12 }));
		expect(state.run?.run_number).toBe(12);
		expect(buildPhaseLabel(state)).toBe("In progress");
		expect(buildPhaseLabel({ phase: "waiting" })).toBe("Waiting");
	});
});

describe("failed build step", () => {
	const jobs = (name: string) => [{ conclusion: "failure", steps: [{ name: "Set up job", conclusion: "success" }, { name, conclusion: "failure" }] }];

	it("names Glint workflow steps without their arguments", () => {
		expect(failedBuildStep(jobs("Run bash scripts/build-site.sh -d 'Private notes'"))).toBe("Glint build");
		expect(failedBuildStep(jobs("Run actions/deploy-pages@v5"))).toBe("Pages deploy");
	});

	it("hides custom step names", () => {
		expect(failedBuildStep(jobs("Upload to jane.example"))).toBe("a custom step");
		expect(failedBuildStep([])).toBe("an unknown step");
	});
});

describe("build watcher", () => {
	it("ignores an error from a superseded request", async () => {
		const timer = vi.fn();
		vi.stubGlobal("window", { setTimeout: timer, clearTimeout: vi.fn() });
		try {
			let fail!: (error: Error) => void;
			const old = new Promise<never>((_, reject) => { fail = reject; });
			const listWorkflowRunsForCommit = vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce([
				run({ head_sha: "new", status: "completed", conclusion: "success" }),
			]);
			const watcher = new BuildWatcher({ listWorkflowRunsForCommit } as unknown as GitHubApi);
			watcher.watch("owner", "repo", "old");
			watcher.watch("owner", "repo", "new");
			await Promise.resolve();
			expect(watcher.current.phase).toBe("success");

			fail(new Error("Old request failed"));
			await Promise.resolve();
			expect(watcher.current.phase).toBe("success");
			expect(timer).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
