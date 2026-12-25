import { StoredTokens } from "./SecretTokens";
import { DeviceFlowError, refreshAccessToken } from "./DeviceFlowAuth";

export class AuthService {
	constructor(
		private readonly tokenStore: { load(): StoredTokens | null; save(tokens: StoredTokens): void; clear(): void },
		private readonly onExpired?: (error: DeviceFlowError) => void,
	) {}

	get tokens(): StoredTokens | null {
		return this.tokenStore.load();
	}

	get isLoggedIn(): boolean {
		return Boolean(this.tokens?.accessToken);
	}

	async getAccessToken(forceRefresh = false): Promise<string | null> {
		const tokens = this.tokens;
		if (!tokens?.accessToken) return null;
		const nearExpiry =
			typeof tokens.expiresAt === "number" && tokens.expiresAt - Date.now() < 120_000;
		if (!forceRefresh && !nearExpiry) return tokens.accessToken;
		if (!tokens.refreshToken) return tokens.accessToken;
		try {
			const refreshed = await refreshAccessToken(tokens.refreshToken);
			this.tokenStore.save(refreshed);
			return refreshed.accessToken;
		} catch (error) {
			if (error instanceof DeviceFlowError) {
				this.onExpired?.(error);
				this.tokenStore.clear();
				return null;
			}
			throw error;
		}
	}

	saveTokens(tokens: StoredTokens): void {
		this.tokenStore.save(tokens);
	}

	logout(): void {
		this.tokenStore.clear();
	}
}
