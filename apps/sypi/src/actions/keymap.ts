import { compileKeymap, type SytuiCompiledKeymap } from "sytui";
import type { SypiConfig } from "../config/schema.ts";
import type { ActionOverrides } from "./catalog.ts";
import { keyBindings } from "./defaults.ts";

/** The SyTUI keymap for the user's key settings; throws with the reason when a key is invalid. */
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
