import { describe, expect, it } from "vitest";
import { nextCheckedState } from "../src/utils/toggle";

describe("nextCheckedState", () => {
	it("selects when the box is empty", () => {
		expect(nextCheckedState("false")).toBe(true);
	});

	it("deselects when the box is ticked, so a second click undoes the first", () => {
		expect(nextCheckedState("true")).toBe(false);
	});

	it("selects everything from a partial state", () => {
		expect(nextCheckedState("mixed")).toBe(true);
	});

	it("treats a missing attribute as empty", () => {
		expect(nextCheckedState(null)).toBe(true);
	});

	it("alternates across repeated clicks", () => {
		let aria = "false";
		const seen: boolean[] = [];
		for (let click = 0; click < 4; click += 1) {
			const next = nextCheckedState(aria);
			seen.push(next);
			aria = String(next);
		}
		expect(seen).toEqual([true, false, true, false]);
	});
});
