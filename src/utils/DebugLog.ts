import { DeviceFlowError } from "../auth/DeviceFlowAuth";
import type { BuildPhase, BuildStep } from "../publish/BuildStatus";

const MAX_LINES = 200;
const MAX_FRAMES = 6;

/** Only these fixed texts can be logged, so names and content cannot slip in. */
export type LogEvent =
	| "plugin loaded"
	| "review loading"
	| "review ready"
	| "review failed"
	| "publish started"
	| "publish saved"
	| "publish conflict"
	| "publish failed"
	| "sign-in started"
	| "sign-in completed"
	| "sign-in failed"
	| "session expired"
	| "account check failed"
	| "app check failed"
	| "repository list failed"
	| "setup started"
	| "setup saved"
	| "setup failed"
	| "settings failed"
	| "homepage change failed"
	| "preview failed"
	| "live restore failed"
	| "site preview started"
	| "site preview ready"
	| "site preview failed"
	| "unexpected error"
	| `build failed at ${BuildStep}`
	| `build ${BuildPhase}`;

const ROUTE_WORDS = new Set([
	"user", "users", "installations", "repositories", "repos", "git", "ref", "refs", "heads", "tags", "blobs", "trees",
	"commits", "branches", "contents", "pages", "actions", "runs", "workflows", "releases", "latest",
]);
const USER_VALUE_AFTER = new Set(["contents", "heads", "tags", "branches"]);

/** A short record of what the plugin did, kept in memory until Obsidian closes. */
export class DebugLog {
	private lines: string[] = [];

	add(event: LogEvent, data: Record<string, number | boolean> = {}): void {
		this.write([event, ...Object.entries(data).map(([key, value]) => `${key}=${value}`)].join(" "));
	}

	request(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, status: number): void {
		this.write(`request failed ${method} ${safeRoute(path)} status=${status}`);
	}

	error(event: LogEvent, error: unknown, data: Record<string, number | boolean> = {}): void {
		this.add(event, data);
		this.write(`  ${describeError(error)}`);
	}

	text(): string {
		return this.lines.join("\n");
	}

	private write(line: string): void {
		this.lines.push(`${new Date().toISOString().slice(0, 19)}Z ${line}`);
		if (this.lines.length > MAX_LINES) this.lines.shift();
	}
}

/** Keeps the shape of a GitHub API path and hides owners, repositories, branches and files. */
export function safeRoute(path: string): string {
	const parts = path.replace(/^https?:\/\/[^/]+/, "").split(/[?#]/)[0]?.split("/").filter(Boolean) ?? [];
	const safe: string[] = [];
	for (const [index, part] of parts.entries()) {
		const isRepoName = parts[0] === "repos" && (index === 1 || index === 2);
		safe.push(!isRepoName && ROUTE_WORDS.has(part) ? part : "*");
		if (!isRepoName && USER_VALUE_AFTER.has(part) && index < parts.length - 1) {
			safe.push("*");
			break;
		}
	}
	return "/" + safe.join("/");
}

/** Describes an error by type, status and position. Messages can contain paths, so most are left out. */
export function describeError(error: unknown): string {
	if (!(error instanceof Error)) return "unknown error";
	const parts = [/^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "Error"];
	if ("status" in error && typeof error.status === "number") parts.push(`status=${error.status}`);
	if ("code" in error && typeof error.code === "string" && (error instanceof DeviceFlowError || /^E[A-Z]{2,15}$/.test(error.code))) {
		parts.push(`code=${error.code}`);
	}
	if (error instanceof TypeError || error instanceof ReferenceError || error instanceof RangeError) {
		parts.push(`"${error.message.replace(/(['"`])(.*?)\1/g, (quoted, _quote, value: string) =>
			/^[A-Za-z_$][\w$]*$/.test(value) ? quoted : "*").replace(/\S*[/\\@]\S*/g, "*").slice(0, 160)}"`);
	}
	const frames = [...(error.stack ?? "").matchAll(/plugin:glint-publish:(\d+:\d+)/g)].slice(0, MAX_FRAMES).map(match => match[1]);
	if (frames.length) parts.push(`at ${frames.join(" < ")}`);
	return parts.join(" ");
}
