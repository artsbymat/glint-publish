import { App } from "obsidian";
import { ACCESS_TOKEN_SECRET, REFRESH_TOKEN_SECRET, TOKEN_EXPIRY_SECRET } from "../constants";

export interface StoredTokens {
	accessToken: string;
	refreshToken?: string;
	expiresAt?: number;
}

export class SecretTokens {
	constructor(private readonly app: App) {}

	load(): StoredTokens | null {
		const accessToken = this.app.secretStorage.getSecret(ACCESS_TOKEN_SECRET);
		if (!accessToken) return null;
		const refreshToken = this.app.secretStorage.getSecret(REFRESH_TOKEN_SECRET) ?? undefined;
		const expiryRaw = this.app.secretStorage.getSecret(TOKEN_EXPIRY_SECRET);
		const expiresAt = expiryRaw && expiryRaw.trim() ? Number(expiryRaw) : undefined;
		return {
			accessToken,
			refreshToken,
			expiresAt: Number.isFinite(expiresAt) ? expiresAt : undefined,
		};
	}

	save(tokens: StoredTokens): void {
		this.app.secretStorage.setSecret(ACCESS_TOKEN_SECRET, tokens.accessToken);
		if (tokens.refreshToken) {
			this.app.secretStorage.setSecret(REFRESH_TOKEN_SECRET, tokens.refreshToken);
		} else {
			this.app.secretStorage.setSecret(REFRESH_TOKEN_SECRET, "");
		}
		this.app.secretStorage.setSecret(
			TOKEN_EXPIRY_SECRET,
			tokens.expiresAt ? String(tokens.expiresAt) : "",
		);
	}

	clear(): void {
		this.app.secretStorage.setSecret(ACCESS_TOKEN_SECRET, "");
		this.app.secretStorage.setSecret(REFRESH_TOKEN_SECRET, "");
		this.app.secretStorage.setSecret(TOKEN_EXPIRY_SECRET, "");
	}
}
