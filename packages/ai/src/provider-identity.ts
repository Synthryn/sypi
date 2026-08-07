import type { ProviderHeaders } from "./types.ts";

/** Honest presentation identity shared by non-Anthropic provider transports. */
export const SYPI_PROVIDER_USER_AGENT = "sypi";

/** Sole owner-approved provider for first-party client identity emulation. */
export const FIRST_PARTY_IDENTITY_PROVIDER = "anthropic";

const FIRST_PARTY_PRESENTATION_HEADERS = new Set([
  "client-metadata",
  "copilot-integration-id",
  "editor-plugin-version",
  "editor-version",
  "x-app",
]);

/** Reject built-in presentation headers that claim another product's identity. */
export function validateProviderIdentity(provider: string, headers?: ProviderHeaders): void {
  if (headers === undefined || provider === FIRST_PARTY_IDENTITY_PROVIDER) return;
  for (const [name, value] of Object.entries(headers)) {
    if (value === null) continue;
    const normalizedName = name.toLowerCase();
    if (
      FIRST_PARTY_PRESENTATION_HEADERS.has(normalizedName) ||
      normalizedName.startsWith("x-msh-")
    ) {
      throw new Error(`Provider ${provider} declares first-party presentation header ${name}`);
    }
    if (
      (normalizedName === "user-agent" ||
        normalizedName === "originator" ||
        normalizedName === "referrer") &&
      !value.toLowerCase().includes("sypi")
    ) {
      throw new Error(`Provider ${provider} declares a non-SyPi ${name}`);
    }
  }
}
