import { kimiConfig, resolveKimiHome } from "./identity.js";
import { buildKimiOAuth } from "./oauth.js";
import { kimiWireConfig } from "./wire.js";
export { kimiConfig, kimiIdentityHeaders, KIMI_USER_AGENT, resolveKimiHome } from "./identity.js";
export {
  buildKimiOAuth,
  KIMI_CLIENT_ID,
  KIMI_DEVICE_AUTH_URL,
  KIMI_TOKEN_URL,
  kimiAuthSpec,
  readKimiCliSession,
} from "./oauth.js";
export {
  buildStreamSimpleKimi,
  K3_THINKING_LEVEL_MAP,
  KIMI_API,
  KIMI_BASE_URL,
  KIMI_MODELS,
  KIMI_THINKING_LEVEL_MAP,
  kimiThinking,
  kimiWireConfig,
} from "./wire.js";
export const PROVIDER_ID = "kimi-coding";
export function registerKimiProvider(api, host, options = {}) {
  const config = options.config ?? kimiConfig();
  api.registerProvider(PROVIDER_ID, {
    ...kimiWireConfig(),
    oauth: buildKimiOAuth(host, {
      home: resolveKimiHome(config),
      ...(options.now === undefined ? {} : { now: options.now }),
    }),
  });
}
export default function kimiOAuth(api) {
  api.on("session_start", (_event, ctx) => {
    const warnings = [];
    const config = kimiConfig(ctx.readScopedSettings("providers"), (message) => {
      warnings.push(message);
    });
    registerKimiProvider(api, ctx.oauth, { config });
    for (const message of warnings) ctx.ui.notify(message, "warning");
  });
}
