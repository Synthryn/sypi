import { piMessagesApi } from "../api/pi-messages.lazy.ts";
import { envApiKeyAuth, lazyOAuth } from "../auth/helpers.ts";
import { loadRadiusOAuth } from "../auth/oauth/load.ts";
import type { Provider } from "../models.ts";
import type { SafeFetchIO } from "../utils/safe-fetch.ts";
import {
  DEFAULT_RADIUS_GATEWAY,
  getRadiusModels,
  getRadiusModelsFromConfig,
  loadRadiusGatewayConfig,
  normalizeRadiusGatewayUrl,
  radiusBaseUrlRejection,
} from "./radius-config.ts";

export interface RadiusProviderOptions {
  id?: string;
  name?: string;
  gateway?: string;
  /**
   * Overrides the catalog fetch's network boundary; undefined keeps the guarded
   * default (DNS-pinned, address-checked). This is a constructor parameter, not
   * something models.json or a registered extension can set, so nothing reachable
   * over the network or from stored configuration can supply one - only code
   * already running in this process can, which is what lets a test substitute the
   * transport without opening a production path around the pin.
   */
  io?: SafeFetchIO;
}

/** Radius gateway provider with a persisted, dynamically refreshed catalog. */
export function radiusProvider(options: RadiusProviderOptions = {}): Provider<"pi-messages"> {
  const id = options.id ?? "radius";
  const name = options.name ?? "Radius";
  const gateway = normalizeRadiusGatewayUrl(options.gateway ?? DEFAULT_RADIUS_GATEWAY);
  const io = options.io;
  let models = getRadiusModels(id, undefined, gateway);
  let inflightRefresh: Promise<void> | undefined;
  const streams = piMessagesApi();

  return {
    id,
    name,
    auth: {
      apiKey: envApiKeyAuth("Radius API key", ["RADIUS_API_KEY"]),
      oauth: lazyOAuth({ name, load: () => loadRadiusOAuth({ name, gateway }) }),
    },
    getModels: () => models,
    refreshModels: (context) => {
      inflightRefresh ??= (async () => {
        try {
          const stored = await context.store.read();
          // A stored catalog predates this check, so its base urls are re-checked
          // rather than trusted: every one of them is a token destination.
          if (stored)
            models = stored.models.filter(
              (model) =>
                model.provider === id &&
                radiusBaseUrlRejection(model.baseUrl, gateway) === undefined,
            ) as typeof models;

          // Import catalogs cached by the pre-ModelsStore Radius implementation.
          if (!stored && context.credential?.type === "oauth") {
            const legacy = getRadiusModels(id, context.credential, gateway);
            if (legacy.length > 0) {
              models = legacy;
              await context.store.write({ models: legacy, checkedAt: Date.now() });
            }
          }

          if (!context.allowNetwork || context.signal?.aborted) return;
          const apiKey =
            context.credential?.type === "oauth"
              ? context.credential.access
              : context.credential?.key;
          const config = await loadRadiusGatewayConfig(gateway, apiKey, context.signal, io);
          if (context.signal?.aborted) return;
          models = getRadiusModelsFromConfig(id, config);
          await context.store.write({ models, checkedAt: Date.now() });
        } finally {
          inflightRefresh = undefined;
        }
      })();
      return inflightRefresh;
    },
    stream: (model, context, streamOptions) => streams.stream(model, context, streamOptions),
    streamSimple: (model, context, streamOptions) =>
      streams.streamSimple(model, context, streamOptions),
  };
}
