import { homedir } from "node:os";
import { join } from "node:path";
import { readExtConfig } from "@synthryn/sypi-coding-agent/extension-api";
export const KIMI_USER_AGENT = "sypi";
function defaultKimiCodeHome() {
  return join(homedir(), ".kimi-code");
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function coerceHome(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}
export function kimiConfig(providers, onBadKey) {
  const raw = providers?.["kimi"];
  if (raw === undefined) return { home: defaultKimiCodeHome() };
  if (!isRecord(raw)) {
    onBadKey?.("provider:kimi invalid providers.kimi; using defaults", "kimi");
    return { home: defaultKimiCodeHome() };
  }
  return readExtConfig(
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
export function resolveKimiHome(config = kimiConfig()) {
  const override = process.env["KIMI_CODE_HOME"]?.trim();
  return override !== undefined && override !== "" ? override : config.home;
}
export function kimiIdentityHeaders() {
  return { "User-Agent": KIMI_USER_AGENT };
}
