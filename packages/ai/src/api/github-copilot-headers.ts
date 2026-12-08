import type { Message } from "../types.ts";

// Copilot expects X-Initiator to indicate whether the request is user-initiated
// or agent-initiated (e.g. follow-up after assistant/tool messages).
export function inferCopilotInitiator(messages: Message[]): "user" | "agent" {
	const last = messages[messages.length - 1];
	return last && last.role !== "user" ? "agent" : "user";
}

// Copilot requires Copilot-Vision-Request header when sending images
export function hasCopilotVisionInput(messages: Message[]): boolean {
	return messages.some((msg) => {
		if (msg.role === "user" && Array.isArray(msg.content)) {
			return msg.content.some((c) => c.type === "image");
		}
		if (msg.role === "toolResult" && Array.isArray(msg.content)) {
			return msg.content.some((c) => c.type === "image");
		}
		return false;
	});
}

export function buildCopilotDynamicHeaders(params: {
	messages: Message[];
	hasImages: boolean;
}): Record<string, string> {
	const headers: Record<string, string> = {
		"X-Initiator": inferCopilotInitiator(params.messages),
		"Openai-Intent": "conversation-edits",
	};

	if (params.hasImages) {
		headers["Copilot-Vision-Request"] = "true";
	}

	return headers;
}

/**
 * Extract provider-reported GitHub Copilot AI credits (AIU) from a streamed chunk/event.
 * Copilot attaches `copilot_usage: { total_nano_aiu: number, ... }` where 1 AIU = 1e9 nano-AIU.
 */
export function extractCopilotCredits(event: unknown): number | undefined {
	if (!event || typeof event !== "object") return undefined;
	const copilotUsage = (event as { copilot_usage?: unknown }).copilot_usage;
	if (!copilotUsage || typeof copilotUsage !== "object") return undefined;
	const totalNanoAiu = (copilotUsage as { total_nano_aiu?: unknown }).total_nano_aiu;
	if (typeof totalNanoAiu !== "number" || !Number.isFinite(totalNanoAiu) || totalNanoAiu < 0) {
		return undefined;
	}
	return totalNanoAiu / 1e9;
}
