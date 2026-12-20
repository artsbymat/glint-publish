import { describe, expect, it } from "vitest";
import { buildPhaseLabel, mapRun } from "../src/publish/BuildStatus";
import { GitHubWorkflowRun } from "../src/github/GitHubApi";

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
		expect(buildPhaseLabel({ phase: "waiting" })).toBe("Waiting for run");
	});
});
