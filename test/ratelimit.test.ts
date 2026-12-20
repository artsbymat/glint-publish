import { describe, expect, it } from "vitest";
import {
	isPrimaryLimitExceeded,
	looksLikeSecondaryLimit,
	resetLabel,
	retryAfterMs,
} from "../src/github/GitHubClient";

describe("rate limit classification", () => {
	it("treats a spent hourly quota as primary, which must not be retried", () => {
		expect(isPrimaryLimitExceeded({ "x-ratelimit-remaining": "0" })).toBe(true);
		expect(isPrimaryLimitExceeded({ "x-ratelimit-remaining": "12" })).toBe(false);
		expect(isPrimaryLimitExceeded(undefined)).toBe(false);
	});

	it("recognises a secondary limit from the message", () => {
		expect(
			looksLikeSecondaryLimit(
				"You have exceeded a secondary rate limit. Please wait a few minutes before you try again.",
				{ "x-ratelimit-remaining": "900" },
			),
		).toBe(true);
	});

	it("recognises a secondary limit from a Retry-After header", () => {
		expect(looksLikeSecondaryLimit("Forbidden", { "retry-after": "60" })).toBe(true);
	});

	it("does not mistake a permission error for a rate limit", () => {
		expect(
			looksLikeSecondaryLimit("Resource not accessible by integration", {
				"x-ratelimit-remaining": "4980",
			}),
		).toBe(false);
	});

	it("waits the Retry-After interval rather than the default minute", () => {
		expect(retryAfterMs({ "retry-after": "7" }, 0)).toBe(7_000);
	});

	it("falls back to escalating waits when Retry-After is absent", () => {
		expect(retryAfterMs(undefined, 0)).toBe(60_000);
		expect(retryAfterMs(undefined, 1)).toBe(120_000);
	});

	it("caps an absurd Retry-After at two minutes", () => {
		expect(retryAfterMs({ "retry-after": "86400" }, 0)).toBe(120_000);
	});

	it("tells the user when the hourly quota resets", () => {
		const now = 1_700_000_000_000;
		const reset = Math.floor(now / 1000) + 12 * 60;
		expect(resetLabel({ "x-ratelimit-reset": String(reset) }, now)).toBe("in 12 minutes");
	});

	it("spells out an hour-long wait", () => {
		const now = 1_700_000_000_000;
		const reset = Math.floor(now / 1000) + 64 * 60;
		expect(resetLabel({ "x-ratelimit-reset": String(reset) }, now)).toBe("in 1 hour 4 minutes");
	});

	it("says soon when the reset header is missing", () => {
		expect(resetLabel(undefined)).toBe("soon");
	});
});
