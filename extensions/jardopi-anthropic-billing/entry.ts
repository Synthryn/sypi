/**
 * Gate-before-import entry stub (T-304). Pi's manifest points here instead of
 * `index.ts` so a profile-disabled extension is never transpiled by jiti.
 * Keep this file dependency-free: `core/lazy.ts` only, real module via the
 * dynamic-import thunk.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { lazyExtension } from "../../core/lazy.ts";

export default function (pi: ExtensionAPI): Promise<void> {
  return lazyExtension(pi, "jardopi-anthropic-billing", () => import("./index.ts"));
}
