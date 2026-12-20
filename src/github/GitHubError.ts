export class GitHubError extends Error {
	readonly status: number;
	readonly documentationUrl?: string;

	constructor(status: number, message: string, documentationUrl?: string) {
		super(message);
		this.name = "GitHubError";
		this.status = status;
		this.documentationUrl = documentationUrl;
	}
}

export function mapGitHubError(status: number, message: string, documentationUrl?: string): GitHubError {
	const normalized = message.replace(/\s+/g, " ").trim();
	switch (status) {
		case 401:
			return new GitHubError(status, "GitHub sign-in expired. Sign in again to continue.", documentationUrl);
		case 403:
			return new GitHubError(
				status,
				`GitHub denied this action. Check that the Glint Publish app is installed on the repository and has the required permissions.${normalized ? ` (${normalized})` : ""}`,
				documentationUrl,
			);
		case 404:
			return new GitHubError(
				status,
				"Repository, branch, or file not found. Check the site settings and app access.",
				documentationUrl,
			);
		case 409:
		case 422:
			return new GitHubError(
				status,
				`GitHub rejected the change because the repository moved on. Review the latest changes and publish again.${normalized ? ` (${normalized})` : ""}`,
				documentationUrl,
			);
		case 429:
			return new GitHubError(status, "GitHub rate limit reached. Wait a moment and try again.", documentationUrl);
		default:
			return new GitHubError(
				status,
				normalized || `GitHub request failed (${status}).`,
				documentationUrl,
			);
	}
}

export function errorMessage(error: unknown): string {
	if (error instanceof GitHubError) return error.message;
	if (error instanceof Error) return error.message;
	return String(error);
}
