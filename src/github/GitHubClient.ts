import { requestUrl, RequestUrlParam } from "obsidian";
import { GITHUB_API } from "../constants";
import { GitHubError, mapGitHubError } from "./GitHubError";

export type TokenProvider = (forceRefresh?: boolean) => Promise<string | null>;

export interface GitHubRequestOptions {
	method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
	body?: unknown;
	accept?: string;
	raw?: boolean;
	signal?: AbortSignal;
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

export class GitHubClient {
	constructor(
		private readonly tokenProvider: TokenProvider,
		private readonly onFailure?: (method: NonNullable<GitHubRequestOptions["method"]>, path: string, status: number) => void,
	) {}

	async request<T = unknown>(path: string, options: GitHubRequestOptions = {}): Promise<T> {
		const token = await this.tokenProvider();
		if (!token) throw new GitHubError(401, "Sign in to GitHub to continue.");
		try {
			return await this.send<T>(path, token, options);
		} catch (error) {
			if (error instanceof GitHubError && error.status === 401) {
				const refreshed = await this.tokenProvider(true);
				if (refreshed && refreshed !== token) return this.send<T>(path, refreshed, options);
			}
			throw error;
		}
	}

	async text(path: string): Promise<string> {
		return this.request<string>(path, { raw: true });
	}

	publicRequest(path: string): Promise<unknown> {
		return this.send(path, null, {});
	}

	private async send<T>(path: string, token: string | null, options: GitHubRequestOptions): Promise<T> {
		const url = path.startsWith("http") ? path : `${GITHUB_API}${path}`;
		const headers: Record<string, string> = {
			Accept: options.accept ?? "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent": "glint-publish-obsidian",
		};
		if (token) headers.Authorization = `Bearer ${token}`;
		let body: string | undefined;
		if (options.body !== undefined) {
			headers["Content-Type"] = "application/json";
			body = JSON.stringify(options.body);
		}

		let lastError: unknown;
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const method = options.method ?? "GET";
			try {
				if (method === "GET") {
					headers["Cache-Control"] = "no-cache";
					headers.Pragma = "no-cache";
				}
				const params: RequestUrlParam = {
					url,
					method,
					headers,
					body,
					throw: false,
				};
				const response = await requestUrl(params);
				if (response.status >= 200 && response.status < 300) {
					if (options.raw) return response.text as T;
					return (response.text ? JSON.parse(response.text) : undefined) as T;
				}
				this.onFailure?.(method, path, response.status);
				const payload = parseErrorPayload(response.text);
				if (response.status === 403 && isPrimaryLimitExceeded(response.headers)) {
					throw new GitHubError(
						response.status,
						`GitHub's hourly request limit is used up. It resets ${resetLabel(response.headers)}. Try again then.`,
						payload.documentation_url,
					);
				}
				const secondary = response.status === 403 && looksLikeSecondaryLimit(payload.message, response.headers);
				if (secondary) {
					const error = new GitHubError(
						response.status,
						"GitHub is throttling this publish after too many requests at once. It will retry shortly.",
						payload.documentation_url,
					);
					if (attempt < 2) {
						lastError = error;
						await wait(retryAfterMs(response.headers, attempt));
						continue;
					}
					throw error;
				}
				const error = mapGitHubError(response.status, payload.message, payload.documentation_url);
				if (RETRYABLE.has(response.status) && attempt < 2) {
					lastError = error;
					await wait(500 * 2 ** attempt);
					continue;
				}
				throw error;
			} catch (error) {
				if (error instanceof GitHubError) throw error;
				this.onFailure?.(method, path, 0);
				lastError = error;
				if (attempt < 2) {
					await wait(500 * 2 ** attempt);
					continue;
				}
				throw new GitHubError(0, `Network request to GitHub failed: ${String(error)}`);
			}
		}
		throw lastError instanceof Error ? lastError : new GitHubError(0, "GitHub request failed.");
	}
}

export function isPrimaryLimitExceeded(headers?: Record<string, string>): boolean {
	return headerValue(headers, "x-ratelimit-remaining") === "0";
}

export function resetLabel(headers?: Record<string, string>, now = Date.now()): string {
	const raw = headerValue(headers, "x-ratelimit-reset");
	const seconds = raw === null ? NaN : Number(raw);
	if (!Number.isFinite(seconds)) return "soon";
	const minutes = Math.max(1, Math.ceil((seconds * 1000 - now) / 60_000));
	if (minutes < 60) return `in ${minutes} minute${minutes === 1 ? "" : "s"}`;
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	return `in ${hours} hour${hours === 1 ? "" : "s"}${rest ? ` ${rest} minutes` : ""}`;
}

export function looksLikeSecondaryLimit(message: string, headers?: Record<string, string>): boolean {
	const retryAfter = headerValue(headers, "retry-after");
	const remaining = headerValue(headers, "x-ratelimit-remaining");
	if (retryAfter !== null) return true;
	if (remaining === "0") return true;
	return /secondary rate limit|abuse detection|you have exceeded/i.test(message);
}

export function retryAfterMs(headers: Record<string, string> | undefined, attempt: number): number {
	const raw = headerValue(headers, "retry-after");
	const seconds = raw === null ? NaN : Number(raw);
	if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds, 120) * 1000;
	return 60_000 * (attempt + 1);
}

function headerValue(headers: Record<string, string> | undefined, name: string): string | null {
	if (!headers) return null;
	const want = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === want) return value;
	}
	return null;
}

function parseErrorPayload(text: string): { message: string; documentation_url?: string } {
	if (!text) return { message: "" };
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed === "object" && parsed !== null) {
			const record = parsed as Record<string, unknown>;
			return {
				message: typeof record.message === "string" ? record.message : "",
				documentation_url:
					typeof record.documentation_url === "string" ? record.documentation_url : undefined,
			};
		}
	} catch {
		// GitHub can return plain text instead of JSON.
	}
	return { message: text.slice(0, 300) };
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}
