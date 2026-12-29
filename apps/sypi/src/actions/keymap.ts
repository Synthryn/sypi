import { compileKeymap, type SytuiCompiledKeymap } from "@synthryn/sytui";
import type { SypiConfig } from "../config/schema.ts";
import type { ActionOverrides } from "./overrides.ts";
import { keyBindings, shippedCatalog } from "./defaults.ts";

export function buildKeymap(config: SypiConfig, overrides?: ActionOverrides): SytuiCompiledKeymap {
  const compiled = compileKeymap(
    keyBindings(config, overrides).map((binding) => ({
      ...binding,
      source: "application" as const,
    })),
    // A user's sequence may start with another action's key; that must not stop SyPi from starting.
    { prefixConflicts: "diagnose", timeoutMs: config.keys.chordTimeoutMs },
  );
  if (!compiled.ok) throw new Error(`invalid keys setting: ${compiled.error.code}`);
  return compiled.value;
}

/** The key settings SyPi could not honour, one line per chord, naming the actions. */
export function keyProblems(config: SypiConfig): readonly string[] {
  const { diagnostics, clashes } = shippedCatalog(config);
  return [...diagnostics.filter((line) => line.startsWith("key setting of ")), ...clashes];
}
