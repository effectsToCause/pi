import { describe, expect, it } from "vitest";
import { extractCopilotCredits } from "../src/api/github-copilot-headers.ts";

describe("extractCopilotCredits", () => {
	it("converts copilot_usage.total_nano_aiu to credit units (1 AIU = 1e9 nano-AIU)", () => {
		expect(
			extractCopilotCredits({
				copilot_usage: {
					total_nano_aiu: 683_130_000,
					token_details: [],
				},
			}),
		).toBeCloseTo(0.68313, 8);
	});

	it("preserves explicit zero credits for included 0-credit models", () => {
		expect(
			extractCopilotCredits({
				copilot_usage: {
					total_nano_aiu: 0,
				},
			}),
		).toBe(0);
	});

	it("returns undefined when copilot_usage is missing or malformed", () => {
		expect(extractCopilotCredits(null)).toBeUndefined();
		expect(extractCopilotCredits({})).toBeUndefined();
		expect(extractCopilotCredits({ copilot_usage: {} })).toBeUndefined();
		expect(extractCopilotCredits({ copilot_usage: { total_nano_aiu: -1 } })).toBeUndefined();
		expect(extractCopilotCredits({ copilot_usage: { total_nano_aiu: Number.NaN } })).toBeUndefined();
		expect(extractCopilotCredits({ copilot_usage: { total_nano_aiu: "100" } })).toBeUndefined();
	});
});
