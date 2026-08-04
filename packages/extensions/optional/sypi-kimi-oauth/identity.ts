import { homedir } from "node:os";
import { join } from "node:path";
import { readExtConfig } from "@synthryn/sypi-coding-agent/extension-api";

export const KIMI_USER_AGENT = "sypi";

export interface KimiProviderConfig {
  readonly home: string;
}

function defaultKimiCodeHome(): string {
  return join(homedir(), ".kimi-code");
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function coerceHome(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

export function kimiConfig(
  providers?: Readonly<Record<string, unknown>>,
  onBadKey?: (message: string, key: string) => void,
): KimiProviderConfig {
  const raw = providers?.["kimi"];
  if (raw === undefined) return { home: defaultKimiCodeHome() };
  if (!isRecord(raw)) {
    onBadKey?.("provider:kimi invalid providers.kimi; using defaults", "kimi");
    return { home: defaultKimiCodeHome() };
  }
  return readExtConfig<KimiProviderConfig>(
    raw,
    { home: coerceHome },
    { home: defaultKimiCodeHome() },
    {
      scope: "providers.kimi",
      ...(onBadKey === undefined
        ? {}
        : {
            onBadKey: (_message, key) => {
              onBadKey(`provider:kimi invalid providers.kimi.${key}; using default`, key);
            },
          }),
    },
  );
}

export function resolveKimiHome(config: KimiProviderConfig = kimiConfig()): string {
  const override = process.env["KIMI_CODE_HOME"]?.trim();
  return override !== undefined && override !== "" ? override : config.home;
}

export function kimiIdentityHeaders(): Record<string, string> {
  return { "User-Agent": KIMI_USER_AGENT };
}
