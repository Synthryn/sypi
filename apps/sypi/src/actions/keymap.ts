import { compileKeymap, type SytuiCompiledKeymap } from "@synthryn/sytui";
import type { SypiConfig } from "../config/schema.ts";
import type { ActionOverrides } from "./catalog.ts";
import { keyBindings } from "./defaults.ts";

export function buildKeymap(config: SypiConfig, overrides?: ActionOverrides): SytuiCompiledKeymap {
  const compiled = compileKeymap(
    keyBindings(config, overrides).map((binding) => ({
      ...binding,
      source: "application" as const,
    })),
  );
  if (!compiled.ok) throw new Error(`invalid keys setting: ${compiled.error.code}`);
  return compiled.value;
}
