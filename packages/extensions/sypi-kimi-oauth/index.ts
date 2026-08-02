/** Kimi subscription OAuth and OpenAI-compatible coding endpoint. */
import type { ExtensionAPI, ExtensionOAuthHost } from "@synthryn/sypi-coding-agent/extension-api";
import {
  kimiConfig,
  resolveKimiHome,
  type KimiIdentity,
  type KimiProviderConfig,
} from "./identity.ts";
import { buildKimiOAuth } from "./oauth.ts";
import { kimiWireConfig } from "./wire.ts";

export {
  asciiHeaderValue,
  computeDeviceModel,
  kimiConfig,
  kimiIdentityHeaders,
  KIMI_PLATFORM,
  KIMI_UPSTREAM_VERSION,
  KIMI_USER_AGENT,
  resolveDeviceId,
  resolveKimiHome,
  type DeviceModelInput,
  type KimiIdentity,
  type KimiProviderConfig,
} from "./identity.ts";
export {
  buildKimiOAuth,
  KIMI_CLIENT_ID,
  KIMI_DEVICE_AUTH_URL,
  KIMI_TOKEN_URL,
  kimiAuthSpec,
  readKimiCliSession,
  type KimiAuthSpec,
  type KimiCliSession,
  type KimiOAuthOptions,
} from "./oauth.ts";
export {
  buildStreamSimpleKimi,
  K3_THINKING_LEVEL_MAP,
  KIMI_API,
  KIMI_BASE_URL,
  KIMI_MODELS,
  KIMI_THINKING_LEVEL_MAP,
  kimiThinking,
  kimiWireConfig,
  type KimiStreamDeps,
  type KimiThinkingParam,
  type StreamSimpleFn,
} from "./wire.ts";

export const PROVIDER_ID = "kimi-coding";

export interface KimiRegistrationOptions {
  readonly config?: KimiProviderConfig;
  readonly identity?: KimiIdentity;
  readonly now?: () => number;
}

export function registerKimiProvider(
  pi: Pick<ExtensionAPI, "registerProvider">,
  host: ExtensionOAuthHost,
  options: KimiRegistrationOptions = {},
): void {
  const config = options.config ?? kimiConfig();
  const identity = options.identity;
  pi.registerProvider(PROVIDER_ID, {
    ...kimiWireConfig(identity),
    oauth: buildKimiOAuth(host, {
      home: resolveKimiHome(config),
      ...(identity === undefined ? {} : { identity }),
      ...(options.now === undefined ? {} : { now: options.now }),
    }),
  });
}

export default function kimiOAuth(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    const warnings: string[] = [];
    const config = kimiConfig(ctx.readScopedSettings("providers"), (message) => {
      warnings.push(message);
    });
    registerKimiProvider(pi, ctx.oauth, { config });
    for (const message of warnings) ctx.ui.notify(message, "warning");
  });
}
