import { join } from "node:path";
import { extensionStateDir } from "@synthryn/sypi-coding-agent/extension-api";
import { type MemoryDeps } from "./capture.ts";
import { BGE_SMALL_DIM, type ResolvedEmbedder, resolveEmbedderChecked } from "./embed.ts";
import {
  DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES,
  DEFAULT_LOCAL_EMBEDDER_MODULE,
  localEmbedderOptions,
} from "./config.ts";
import { openStore, type OpenedStore } from "./store.ts";
import type { MemoryCtx, MemoryDepsReader } from "./wiring.ts";

export interface MemoryDepsFactories {
  open(path: string, dim: number): Promise<OpenedStore>;
  resolve(options: ReturnType<typeof localEmbedderOptions>): Promise<ResolvedEmbedder>;
  stateDir(): string;
}

function dependencyCacheKey(ctx: MemoryCtx): string {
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
  const settings = raw as Record<string, unknown>;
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
export function createMemoryDepsReader(
  overrides: Partial<MemoryDepsFactories> = {},
): MemoryDepsReader {
  const open = overrides.open ?? openStore;
  const resolve = overrides.resolve ?? resolveEmbedderChecked;
  const stateDir = overrides.stateDir ?? (() => extensionStateDir("memory"));
  let opened: Promise<OpenedStore> | undefined;
  const cached = new Map<string, Promise<MemoryDeps>>();
  return async (ctx): Promise<MemoryDeps> => {
    const key = dependencyCacheKey(ctx);
    let pending = cached.get(key);
    if (pending === undefined) {
      opened ??= open(join(stateDir(), "memory.db"), BGE_SMALL_DIM);
      pending = (async (): Promise<MemoryDeps> => {
        const [storeResult, embedderResult] = await Promise.all([
          opened,
          resolve(localEmbedderOptions(ctx)),
        ]);
        const notices = [storeResult.notice, embedderResult.notice].filter(
          (line): line is string => line !== undefined,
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
