import { join } from "node:path";
import { extensionStateDir } from "@synthryn/sypi-coding-agent/extension-api";
import {} from "./capture.js";
import { BGE_SMALL_DIM, resolveEmbedderChecked } from "./embed.js";
import {
  DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES,
  DEFAULT_LOCAL_EMBEDDER_MODULE,
  localEmbedderOptions,
} from "./config.js";
import { openStore } from "./store.js";
function dependencyCacheKey(ctx) {
  const raw = ctx.readScopedSettings("memory")?.["localEmbedder"];
  if (raw === undefined || raw === false) return "default";
  if (raw === true) {
    return JSON.stringify([
      "local",
      DEFAULT_LOCAL_EMBEDDER_MODULE,
      DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES,
    ]);
  }
  if (typeof raw !== "object" || raw === null) return "default";
  const settings = raw;
  const moduleSpec =
    typeof settings["module"] === "string" && settings["module"] !== ""
      ? settings["module"]
      : DEFAULT_LOCAL_EMBEDDER_MODULE;
  const footprintMb = settings["footprintMb"];
  const footprintBytes =
    typeof footprintMb === "number" && Number.isFinite(footprintMb) && footprintMb > 0
      ? footprintMb * 1024 * 1024
      : DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES;
  return JSON.stringify(["local", moduleSpec, footprintBytes]);
}
/** Build a reader that shares storage but keys context-dependent embedders by settings. */
export function createMemoryDepsReader(overrides = {}) {
  const open = overrides.open ?? openStore;
  const resolve = overrides.resolve ?? resolveEmbedderChecked;
  const stateDir = overrides.stateDir ?? (() => extensionStateDir("memory"));
  let opened;
  const cached = new Map();
  return async (ctx) => {
    const key = dependencyCacheKey(ctx);
    let pending = cached.get(key);
    if (pending === undefined) {
      opened ??= open(join(stateDir(), "memory.db"), BGE_SMALL_DIM);
      pending = (async () => {
        const [storeResult, embedderResult] = await Promise.all([
          opened,
          resolve(localEmbedderOptions(ctx)),
        ]);
        const notices = [storeResult.notice, embedderResult.notice].filter(
          (line) => line !== undefined,
        );
        return notices.length === 0
          ? { store: storeResult.store, embedder: embedderResult.embedder }
          : {
              store: storeResult.store,
              embedder: embedderResult.embedder,
              notice: notices.join("\n"),
            };
      })();
      cached.set(key, pending);
    }
    try {
      return await pending;
    } catch (error) {
      if (cached.get(key) === pending) cached.delete(key);
      throw error;
    }
  };
}
