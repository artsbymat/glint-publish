import { GitHubApi, GitHubJob, GitHubWorkflowRun } from "../github/GitHubApi";

export type BuildPhase = "waiting" | "queued" | "in_progress" | "success" | "failure" | "cancelled";

export interface BuildState {
	phase: BuildPhase;
	run?: GitHubWorkflowRun;
	message?: string;
}

type Listener = (state: BuildState) => void;

const POLL_INTERVAL = 5_000;
const NO_RUN_MESSAGE_AFTER = 30_000;
const GIVE_UP_AFTER = 10 * 60_000;

export class BuildWatcher {
	private state: BuildState = { phase: "waiting" };
	private listeners = new Set<Listener>();
	private timer: number | null = null;
	private stopped = true;
	private startedAt = 0;
	private generation = 0;

	constructor(private readonly api: GitHubApi) {}

	get current(): BuildState {
		return this.state;
	}

	subscribe(listener: Listener): () => void {
		this.listeners.add(listener);
		listener(this.state);
		return () => this.listeners.delete(listener);
	}

	watch(owner: string, repo: string, commitSha: string, workflow?: string): void {
		this.stop();
		this.stopped = false;
		this.startedAt = Date.now();
		this.generation += 1;
		const generation = this.generation;
		this.setState({ phase: "waiting", message: "Waiting for the GitHub Actions run to appear…" });
		const tick = async (): Promise<void> => {
			if (this.stopped || generation !== this.generation) return;
			try {
				const runs = await this.api.listWorkflowRunsForCommit(owner, repo, commitSha);
				if (this.stopped || generation !== this.generation) return;
				const run = runs.find((candidate) =>
					candidate.head_sha === commitSha &&
					(!workflow || candidate.path?.split("@")[0] === workflow),
				);
				if (!run) {
					const elapsed = Date.now() - this.startedAt;
					this.setState({
						phase: "waiting",
						message:
							elapsed > NO_RUN_MESSAGE_AFTER
								? "No workflow run yet. Check that the repository workflow exists and Actions are enabled."
								: "Waiting for the GitHub Actions run to appear…",
					});
				} else {
					this.setState(mapRun(run));
					if (run.status === "completed") {
						this.stopTimer();
						return;
					}
				}
			} catch (error) {
				if (this.stopped || generation !== this.generation) return;
				this.setState({
					phase: "waiting",
					message: `Could not read the workflow run: ${error instanceof Error ? error.message : String(error)}`,
				});
			}
			if (this.stopped || generation !== this.generation) return;
			if (Date.now() - this.startedAt > GIVE_UP_AFTER) {
				this.setState({
					phase: "waiting",
					message: "Still waiting for GitHub Actions. Open the run on GitHub for details.",
				});
				this.stopTimer();
				return;
			}
			this.timer = window.setTimeout(() => {
				void tick();
			}, POLL_INTERVAL);
		};
		void tick();
	}

	stop(): void {
		this.stopped = true;
		this.generation += 1;
		this.stopTimer();
	}

	reset(): void {
		this.stop();
		this.setState({ phase: "waiting" });
	}

	private stopTimer(): void {
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
	}

	private setState(state: BuildState): void {
		this.state = state;
		for (const listener of this.listeners) listener(state);
	}
}

export function mapRun(run: GitHubWorkflowRun): BuildState {
	if (run.status === "completed") {
		switch (run.conclusion) {
			case "success":
				return { phase: "success", run };
			case "cancelled":
			case "skipped":
				return { phase: "cancelled", run };
			default:
				return { phase: "failure", run };
		}
	}
	if (run.status === "in_progress") return { phase: "in_progress", run };
	return { phase: "queued", run };
}

const BUILD_STEPS = [
	["actions/checkout", "checkout"],
	["Restore Glint snapshot", "cache restore"],
	["actions/configure-pages", "Pages configuration"],
	["scripts/build-site.sh", "Glint build"],
	["Save Glint snapshot", "cache save"],
	["actions/upload-pages-artifact", "site upload"],
	["actions/deploy-pages", "Pages deploy"],
] as const;

export type BuildStep = (typeof BUILD_STEPS)[number][1] | "a custom step" | "an unknown step";

/** Names the failed step from the Glint workflow. Other step names can be private, so they are not returned. */
export function failedBuildStep(jobs: readonly GitHubJob[]): BuildStep {
	const failed = jobs.flatMap(job => job.steps ?? []).find(step => step.conclusion === "failure" || step.conclusion === "timed_out");
	if (!failed) return "an unknown step";
	return BUILD_STEPS.find(([text]) => failed.name.includes(text))?.[1] ?? "a custom step";
}

export function buildPhaseLabel(state: BuildState): string {
	switch (state.phase) {
		case "waiting":
			return "Waiting";
		case "queued":
			return "Queued";
		case "in_progress":
			return "In progress";
		case "success":
			return "Success";
		case "failure":
			return "Failed";
		case "cancelled":
			return "Cancelled";
	}
}
