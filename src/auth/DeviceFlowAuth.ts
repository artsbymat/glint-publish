import { requestUrl } from "obsidian";
import {
	GITHUB_ACCESS_TOKEN_URL,
	GITHUB_DEVICE_CODE_URL,
	GLINT_CLIENT_ID,
} from "../constants";
import { StoredTokens } from "./SecretTokens";

export interface DeviceCodeResponse {
	deviceCode: string;
	userCode: string;
	verificationUri: string;
	expiresIn: number;
	interval: number;
}

export class DeviceFlowError extends Error {
	constructor(
		readonly code: "expired_token" | "access_denied" | "network" | "invalid" | "aborted",
		message: string,
	) {
		super(message);
		this.name = "DeviceFlowError";
	}
}

interface TokenResponse {
	access_token?: string;
	refresh_token?: string;
	expires_in?: number;
	error?: string;
	error_description?: string;
}

async function postForm(url: string, body: Record<string, string>): Promise<TokenResponse> {
	const form = Object.entries(body)
		.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
		.join("&");
	try {
		const response = await requestUrl({
			url,
			method: "POST",
			headers: {
				Accept: "application/json",
				"Content-Type": "application/x-www-form-urlencoded",
			},
			body: form,
			throw: false,
		});
		if (!response.text) throw new DeviceFlowError("network", "GitHub returned an empty response.");
		const parsed: unknown = JSON.parse(response.text);
		if (typeof parsed !== "object" || parsed === null) {
			throw new DeviceFlowError("network", "GitHub returned an unexpected response.");
		}
		return parsed;
	} catch (error) {
		if (error instanceof DeviceFlowError) throw error;
		throw new DeviceFlowError("network", `Could not reach GitHub: ${String(error)}`);
	}
}

export async function startDeviceFlow(): Promise<DeviceCodeResponse> {
	const result = await postForm(GITHUB_DEVICE_CODE_URL, {
		client_id: GLINT_CLIENT_ID,
		scope: "offline_access",
	});
	if (!result.access_token && "error" in result && result.error) {
		throw new DeviceFlowError("invalid", result.error_description ?? result.error);
	}
	const payload = result as unknown as Record<string, unknown>;
	const deviceCode = typeof payload.device_code === "string" ? payload.device_code : "";
	const userCode = typeof payload.user_code === "string" ? payload.user_code : "";
	const verificationUri =
		typeof payload.verification_uri === "string" ? payload.verification_uri : "";
	if (!deviceCode || !userCode || !verificationUri) {
		throw new DeviceFlowError("invalid", "GitHub did not return a device code.");
	}
	return {
		deviceCode,
		userCode,
		verificationUri,
		expiresIn: typeof payload.expires_in === "number" ? payload.expires_in : 900,
		interval: typeof payload.interval === "number" ? payload.interval : 5,
	};
}

export async function pollForAccessToken(
	deviceCode: string,
	intervalSeconds: number,
	expiresInSeconds: number,
	signal?: AbortSignal,
	onTick?: (secondsLeft: number) => void,
): Promise<StoredTokens> {
	let interval = Math.max(intervalSeconds, 5);
	const deadline = Date.now() + Math.max(expiresInSeconds, 60) * 1000;
	while (Date.now() < deadline) {
		await delay(interval * 1000, signal);
		if (signal?.aborted) throw new DeviceFlowError("aborted", "Sign-in was cancelled.");
		const result = await postForm(GITHUB_ACCESS_TOKEN_URL, {
			client_id: GLINT_CLIENT_ID,
			device_code: deviceCode,
			grant_type: "urn:ietf:params:oauth:grant-type:device_code",
		});
		if (result.access_token) {
			return {
				accessToken: result.access_token,
				refreshToken: result.refresh_token,
				expiresAt: result.expires_in ? Date.now() + result.expires_in * 1000 : undefined,
			};
		}
		switch (result.error) {
			case "authorization_pending":
				onTick?.(Math.max(0, Math.round((deadline - Date.now()) / 1000)));
				continue;
			case "slow_down":
				interval += 5;
				onTick?.(Math.max(0, Math.round((deadline - Date.now()) / 1000)));
				continue;
			case "expired_token":
				throw new DeviceFlowError("expired_token", "The sign-in code expired. Start again.");
			case "access_denied":
				throw new DeviceFlowError("access_denied", "GitHub access was denied.");
			default:
				throw new DeviceFlowError(
					"invalid",
					result.error_description ?? result.error ?? "GitHub sign-in failed.",
				);
		}
	}
	throw new DeviceFlowError("expired_token", "The sign-in code expired. Start again.");
}

export async function refreshAccessToken(refreshToken: string): Promise<StoredTokens> {
	const result = await postForm(GITHUB_ACCESS_TOKEN_URL, {
		client_id: GLINT_CLIENT_ID,
		grant_type: "refresh_token",
		refresh_token: refreshToken,
	});
	if (!result.access_token) {
		throw new DeviceFlowError(
			"invalid",
			result.error_description ?? result.error ?? "Could not refresh GitHub access.",
		);
	}
	return {
		accessToken: result.access_token,
		refreshToken: result.refresh_token ?? refreshToken,
		expiresAt: result.expires_in ? Date.now() + result.expires_in * 1000 : undefined,
	};
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DeviceFlowError("aborted", "Sign-in was cancelled."));
			return;
		}
		const timer = window.setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = (): void => {
			window.clearTimeout(timer);
			reject(new DeviceFlowError("aborted", "Sign-in was cancelled."));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}
