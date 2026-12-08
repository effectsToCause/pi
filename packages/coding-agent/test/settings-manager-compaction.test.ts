import { describe, expect, it } from "vitest";
import { shouldCompact } from "../src/core/compaction/compaction.ts";
import { InMemorySettingsStorage, SettingsManager } from "../src/core/settings-manager.ts";

const model = { provider: "provider", id: "family/model" };
const modelKey = "provider/family/model";
const defaults = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };

// Regression coverage for #8133.
describe("compaction model overrides", () => {
	it("uses defaults without compaction settings", () => {
		const manager = SettingsManager.inMemory();
		expect(manager.getCompactionSettings()).toEqual(defaults);
		expect(manager.getCompactionSettings(model)).toEqual(defaults);
	});

	it("resolves each field independently and keeps individual getters consistent", () => {
		const manager = SettingsManager.inMemory({
			compaction: {
				reserveTokens: 8192,
				keepRecentTokens: 10000,
				modelOverrides: { [modelKey]: { reserveTokens: 400000 } },
			},
		});
		expect(manager.getCompactionSettings(model)).toEqual({
			enabled: true,
			reserveTokens: 400000,
			keepRecentTokens: 10000,
		});
		expect(manager.getCompactionReserveTokens(model)).toBe(400000);
		expect(manager.getCompactionKeepRecentTokens(model)).toBe(10000);
		expect(manager.getCompactionSettings()).toEqual({ enabled: true, reserveTokens: 8192, keepRecentTokens: 10000 });

		manager.applyOverrides({ compaction: { modelOverrides: { [modelKey]: { keepRecentTokens: 30000 } } } });
		expect(manager.getCompactionKeepRecentTokens(model)).toBe(30000);
		expect(manager.getCompactionReserveTokens(model)).toBe(400000);
	});

	it("falls back to built-in defaults for missing fields", () => {
		const manager = SettingsManager.inMemory({
			compaction: { modelOverrides: { [modelKey]: { keepRecentTokens: 1024 } } },
		});
		expect(manager.getCompactionSettings(model)).toEqual({ ...defaults, keepRecentTokens: 1024 });
	});

	it("matches exact provider/model IDs, including IDs containing slashes", () => {
		const manager = SettingsManager.inMemory({
			compaction: {
				modelOverrides: {
					[modelKey]: { reserveTokens: 400000 },
					"provider/*": { reserveTokens: 1 },
					"family/model": { reserveTokens: 2 },
				},
			},
		});
		expect(manager.getCompactionReserveTokens(model)).toBe(400000);
		for (const other of [
			{ provider: "other", id: model.id },
			{ provider: model.provider, id: "other" },
			{ provider: model.provider, id: "family/Model" },
		]) {
			expect(manager.getCompactionSettings(other)).toEqual(defaults);
		}
	});

	it("merges project model overrides per field before resolving fallbacks", async () => {
		const storage = new InMemorySettingsStorage();
		storage.withLock("global", () =>
			JSON.stringify({
				compaction: {
					reserveTokens: 8192,
					modelOverrides: {
						[modelKey]: { reserveTokens: 400000, keepRecentTokens: 30000 },
						"provider/other": { keepRecentTokens: 4096 },
					},
				},
			}),
		);
		storage.withLock("project", () =>
			JSON.stringify({
				compaction: { reserveTokens: 1024, modelOverrides: { [modelKey]: { keepRecentTokens: 2000 } } },
			}),
		);
		const manager = SettingsManager.fromStorage(storage);
		expect(manager.getCompactionSettings(model)).toEqual({
			enabled: true,
			reserveTokens: 400000,
			keepRecentTokens: 2000,
		});
		expect(manager.getCompactionSettings({ provider: "provider", id: "other" })).toEqual({
			enabled: true,
			reserveTokens: 1024,
			keepRecentTokens: 4096,
		});
		await manager.reload();
		expect(manager.getCompactionKeepRecentTokens(model)).toBe(2000);
		manager.setProjectTrusted(false);
		expect(manager.getCompactionKeepRecentTokens(model)).toBe(30000);
	});

	it("keeps enabled global and preserves overrides when saving the toggle", async () => {
		const storage = new InMemorySettingsStorage();
		storage.withLock("global", () =>
			JSON.stringify({
				compaction: { modelOverrides: { [modelKey]: { enabled: false, reserveTokens: 400000 } } },
			}),
		);
		const manager = SettingsManager.fromStorage(storage);
		expect(manager.getCompactionSettings(model).enabled).toBe(true);
		manager.setCompactionEnabled(false);
		await manager.flush();
		await manager.reload();
		expect(manager.getCompactionSettings(model)).toEqual({ ...defaults, enabled: false, reserveTokens: 400000 });
	});

	describe.each(["reserveTokens", "keepRecentTokens", "maxContextTokens"] as const)("model override %s", (field) => {
		it.each([null, -1, 1.5, "400000", true, {}, [], Number.MAX_SAFE_INTEGER + 1])(
			"reports invalid token values: %j",
			(value) => {
				const storage = new InMemorySettingsStorage();
				storage.withLock("global", () =>
					JSON.stringify({
						compaction: { modelOverrides: { [modelKey]: { [field]: value } } },
					}),
				);
				const manager = SettingsManager.fromStorage(storage);
				expect(() => manager.getCompactionSettings(model)).toThrow(
					`Invalid compaction.modelOverrides["${modelKey}"].${field} setting: ${String(value)}. Expected a non-negative safe integer.`,
				);
				expect(manager.getCompactionSettings()).toEqual(defaults);
				expect(manager.getCompactionSettings({ provider: "other", id: model.id })).toEqual(defaults);
			},
		);

		it.each([Number.NaN, Infinity, -Infinity])("reports non-finite runtime values: %s", (value) => {
			const manager = SettingsManager.inMemory();
			manager.applyOverrides({ compaction: { modelOverrides: { [modelKey]: { [field]: value } } } });
			expect(() => manager.getCompactionSettings(model)).toThrow(
				`Invalid compaction.modelOverrides["${modelKey}"].${field} setting: ${String(value)}`,
			);
		});
	});

	describe.each(["reserveTokens", "keepRecentTokens", "maxContextTokens"] as const)(
		"ordinary compaction.%s",
		(field) => {
			it.each([null, -1, 1.5, "400000", true, {}, [], Number.MAX_SAFE_INTEGER + 1])(
				"reports invalid values even when a valid model override exists: %j",
				(value) => {
					const storage = new InMemorySettingsStorage();
					storage.withLock("global", () =>
						JSON.stringify({
							compaction: {
								[field]: value,
								modelOverrides: { [modelKey]: { [field]: 4096 } },
							},
						}),
					);
					const manager = SettingsManager.fromStorage(storage);
					const error = `Invalid compaction.${field} setting: ${String(value)}. Expected a non-negative safe integer.`;
					expect(() => manager.getCompactionSettings()).toThrow(error);
					expect(() => manager.getCompactionSettings(model)).toThrow(error);
				},
			);

			it.each([Number.NaN, Infinity, -Infinity])("reports non-finite runtime values: %s", (value) => {
				const manager = SettingsManager.inMemory();
				manager.applyOverrides({ compaction: { [field]: value } });
				expect(() => manager.getCompactionSettings()).toThrow(
					`Invalid compaction.${field} setting: ${String(value)}`,
				);
			});
		},
	);

	it.each([null, false, 42, "invalid", []])("reports malformed model entries: %j", (entry) => {
		const storage = new InMemorySettingsStorage();
		storage.withLock("global", () => JSON.stringify({ compaction: { modelOverrides: { [modelKey]: entry } } }));
		expect(() => SettingsManager.fromStorage(storage).getCompactionSettings(model)).toThrow(
			`Invalid compaction.modelOverrides["${modelKey}"] setting: ${String(entry)}. Expected an object.`,
		);
	});

	it("accepts zero in ordinary settings and model overrides", () => {
		const manager = SettingsManager.inMemory({
			compaction: { reserveTokens: 0, keepRecentTokens: 0 },
		});
		expect(manager.getCompactionSettings(model)).toEqual({ enabled: true, reserveTokens: 0, keepRecentTokens: 0 });
		manager.applyOverrides({
			compaction: {
				reserveTokens: 1000,
				keepRecentTokens: 1000,
				modelOverrides: { [modelKey]: { reserveTokens: 0, keepRecentTokens: 0 } },
			},
		});
		expect(manager.getCompactionSettings(model)).toEqual({ enabled: true, reserveTokens: 0, keepRecentTokens: 0 });
	});

	it("resolves maxContextTokens globally and per model and bounds shouldCompact cleanly", () => {
		const manager = SettingsManager.inMemory({
			compaction: {
				reserveTokens: 24000,
				maxContextTokens: 200000,
				modelOverrides: { [modelKey]: { maxContextTokens: 300000 } },
			},
		});
		expect(manager.getCompactionMaxContextTokens()).toBe(200000);
		expect(manager.getCompactionMaxContextTokens(model)).toBe(300000);
		const globalSettings = manager.getCompactionSettings();
		const modelSettings = manager.getCompactionSettings(model);

		// Large 1M context window: capped at maxContextTokens (200k global / 300k model override)
		expect(shouldCompact(200000, 1048576, globalSettings)).toBe(false);
		expect(shouldCompact(200001, 1048576, globalSettings)).toBe(true);
		expect(shouldCompact(250000, 1048576, modelSettings)).toBe(false);
		expect(shouldCompact(300001, 1048576, modelSettings)).toBe(true);

		// Smaller 128k window: contextWindow - reserveTokens (104k) still triggers before maxContextTokens
		expect(shouldCompact(104000, 128000, globalSettings)).toBe(false);
		expect(shouldCompact(104001, 128000, globalSettings)).toBe(true);

		// 0 disables the cap
		const disabledCap = { ...globalSettings, maxContextTokens: 0 };
		expect(shouldCompact(500000, 1048576, disabledCap)).toBe(false);
		expect(shouldCompact(1024577, 1048576, disabledCap)).toBe(true);
	});

	it("resolves compaction.thinkingLevel globally and per model and validates values", () => {
		const manager = SettingsManager.inMemory({
			compaction: {
				thinkingLevel: "low",
				modelOverrides: { [modelKey]: { thinkingLevel: "medium" } },
			},
		});
		expect(manager.getCompactionThinkingLevel()).toBe("low");
		expect(manager.getCompactionThinkingLevel(model)).toBe("medium");
		expect(manager.getCompactionSettings().thinkingLevel).toBe("low");
		expect(manager.getCompactionSettings(model).thinkingLevel).toBe("medium");

		const invalidManager = SettingsManager.inMemory();
		invalidManager.applyOverrides({ compaction: { thinkingLevel: "turbo" as never } });
		expect(() => invalidManager.getCompactionThinkingLevel()).toThrow("Invalid compaction.thinkingLevel setting");

		const invalidOverride = SettingsManager.inMemory();
		invalidOverride.applyOverrides({
			compaction: { modelOverrides: { [modelKey]: { thinkingLevel: "turbo" as never } } },
		});
		expect(() => invalidOverride.getCompactionThinkingLevel(model)).toThrow(
			`Invalid compaction.modelOverrides["${modelKey}"].thinkingLevel setting`,
		);
	});

	it("resolves compaction.background globally and per model and validates values", () => {
		const manager = SettingsManager.inMemory({
			compaction: {
				background: true,
				modelOverrides: { [modelKey]: { background: false } },
			},
		});
		expect(manager.getCompactionBackground()).toBe(true);
		expect(manager.getCompactionBackground(model)).toBe(false);
		expect(manager.getCompactionSettings().background).toBe(true);
		expect(manager.getCompactionSettings(model).background).toBeUndefined();

		const invalidManager = SettingsManager.inMemory();
		invalidManager.applyOverrides({ compaction: { background: "yes" as never } });
		expect(() => invalidManager.getCompactionBackground()).toThrow("Invalid compaction.background setting");
	});
});
