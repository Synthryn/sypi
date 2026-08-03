import type { ExtensionAPI, InlineExtension } from "../core/extensions/types.ts";
import llamaExtension from "./llama/index.ts";
import { createLocalRuntimeProvider, LOCAL_RUNTIME_PROVIDERS } from "./local-runtime/provider.ts";

export const builtInExtensions: InlineExtension[] = [
  { name: "llama.cpp", factory: llamaExtension, hidden: true },
  ...LOCAL_RUNTIME_PROVIDERS.map((descriptor) => ({
    name: descriptor.id,
    factory: (api: ExtensionAPI) => api.registerProvider(createLocalRuntimeProvider(descriptor)),
    hidden: true,
  })),
];
