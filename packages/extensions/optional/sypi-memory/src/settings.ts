import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { MEMORY_AGGRESSIVENESS_VALUES, resolveMemoryRuntimeSettings } from "./config.ts";

/** Register the memory policy controls exposed by the host Settings workspace. */
export function registerMemorySettings(api: ExtensionAPI): void {
  if (typeof api.registerSettingsRow !== "function") return;
  const settings = (): ReturnType<typeof resolveMemoryRuntimeSettings> =>
    resolveMemoryRuntimeSettings({
      readScopedSettings: (name) => api.readRegistrationScopedSettings(name),
    });
  const booleanValues = ["false", "true"];
  api.registerSettingsRow({
    id: "extension-memory-aggressiveness",
    tab: "tools",
    group: "memory",
    label: "memory retrieval policy",
    description: "choose how much memory retrieval, capture, and curation the agent performs",
    currentValue: () => settings().aggressiveness,
    values: [...MEMORY_AGGRESSIVENESS_VALUES],
    change: (value, ctx): void => {
      if (!(MEMORY_AGGRESSIVENESS_VALUES as readonly string[]).includes(value)) return;
      ctx.updateScopedSettings("memory", (current) => ({ ...current, aggressiveness: value }));
    },
  });
  api.registerSettingsRow({
    id: "extension-memory-auto-capture",
    tab: "tools",
    group: "memory",
    label: "capture session notes",
    description: "let memory summarize useful session context at compaction and shutdown",
    currentValue: () => String(settings().autoCapture),
    values: booleanValues,
    change: (value, ctx): void => {
      ctx.updateScopedSettings("memory", (current) => ({
        ...current,
        autoCapture: value === "true",
      }));
    },
  });
  api.registerSettingsRow({
    id: "extension-memory-dream",
    tab: "tools",
    group: "memory",
    label: "curate memory at shutdown",
    description: "allow periodic local consolidation of saved notes after a session ends",
    currentValue: () => String(settings().dream),
    values: booleanValues,
    change: (value, ctx): void => {
      ctx.updateScopedSettings("memory", (current) => ({ ...current, dream: value === "true" }));
    },
  });
  api.registerSettingsRow({
    id: "extension-memory-research",
    tab: "tools",
    group: "memory",
    label: "restore memory after compaction",
    description: "re-search saved notes after compaction summaries lose useful context",
    currentValue: () => String(settings().reSearch),
    values: booleanValues,
    change: (value, ctx): void => {
      ctx.updateScopedSettings("memory", (current) => ({
        ...current,
        reSearch: value === "true",
      }));
    },
  });
}
