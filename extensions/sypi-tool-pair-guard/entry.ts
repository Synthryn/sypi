/**
 * Gate-before-import stub so a profile-disabled extension is never
 * transpiled by jiti. Keep dependency-free (only `core/lazy.ts`); the
 * real module loads via dynamic import.
 */
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { lazyExtension } from "../../core/lazy.ts";

export default function (pi: ExtensionAPI): Promise<void> {
  return lazyExtension(pi, "sypi-tool-pair-guard", () => import("./index.ts"));
}
