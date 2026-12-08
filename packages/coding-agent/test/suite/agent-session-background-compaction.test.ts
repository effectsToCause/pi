import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionBeforeCompactEvent } from "../../src/core/extensions/index.ts";
import { createHarness, type Harness } from "./harness.ts";

function seedHistory(harness: Harness, totalTokens = 1200): void {
	const model = harness.session.model!;
	for (const label of ["turn-1", "turn-2"]) {
		harness.sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: label.padEnd(400, "x") }],
			timestamp: Date.now() - 2000,
		});
		const assistant = fauxAssistantMessage(label.padEnd(400, "y"), { timestamp: Date.now() - 1000 });
		harness.sessionManager.appendMessage({
			...assistant,
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: { ...assistant.usage, input: totalTokens, totalTokens },
		});
	}
	harness.session.agent.state.messages = harness.sessionManager.buildSessionContext().messages;
}

describe("AgentSession background auto-compaction", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length) harnesses.pop()?.cleanup();
	});

	it("starts compaction without blocking the user turn and preserves turns completed while summarizing", async () => {
		let resolveCompaction!: (summary: string) => void;
		let compactionStartedCount = 0;
		let capturedFirstKeptId = "";

		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 100_000 }],
			tools: [],
			settings: {
				compaction: {
					enabled: true,
					background: true,
					maxContextTokens: 1000,
					reserveTokens: 1000,
					keepRecentTokens: 150,
				},
			},
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event: SessionBeforeCompactEvent) => {
						compactionStartedCount++;
						capturedFirstKeptId = event.preparation.firstKeptEntryId;
						const summary = await new Promise<string>((resolve) => {
							resolveCompaction = resolve;
						});
						return {
							compaction: {
								summary,
								firstKeptEntryId: event.preparation.firstKeptEntryId,
								tokensBefore: event.preparation.tokensBefore,
							},
						};
					});
				},
			],
		});
		harnesses.push(harness);
		seedHistory(harness, 1200);

		const model = harness.session.model!;
		harness.setResponses([
			{
				...fauxAssistantMessage("non-blocking reply"),
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: { ...fauxAssistantMessage("non-blocking reply").usage, input: 1500, totalTokens: 1500 },
			},
		]);

		// Prompt resolves immediately even though background compaction is still pending.
		await harness.session.prompt("keep going while compacting");

		expect(compactionStartedCount).toBe(1);
		expect(harness.session.isCompacting).toBe(false);
		expect(harness.session.isBackgroundCompacting).toBe(true);
		expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
		expect(harness.eventsOfType("compaction_end")).toHaveLength(0);

		// Finish the background compaction while idle: it commits immediately and preserves the turn that ran concurrently.
		resolveCompaction("background summary");
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(harness.session.isBackgroundCompacting).toBe(false);
		const compactionEnds = harness.eventsOfType("compaction_end");
		expect(compactionEnds).toHaveLength(1);
		expect(compactionEnds[0]).toMatchObject({
			reason: "threshold",
			aborted: false,
			background: true,
			result: {
				summary: "background summary",
				firstKeptEntryId: capturedFirstKeptId,
			},
		});

		const projectedTexts = harness.sessionManager.buildSessionContext().messages.map((m) => JSON.stringify(m));
		expect(projectedTexts.some((t) => t.includes("background summary"))).toBe(true);
		expect(projectedTexts.some((t) => t.includes("keep going while compacting"))).toBe(true);
		expect(projectedTexts.some((t) => t.includes("non-blocking reply"))).toBe(true);
	});
});
