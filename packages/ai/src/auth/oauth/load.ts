import type { OAuthAuth } from "../types.ts";
import type { Provider } from "../../models.ts";

/**
 * Loads an OAuth flow module through a variable specifier so bundlers cannot
 * follow the import into Node-only flow code (`node:http` callback servers,
 * `node:crypto` PKCE). The `.ts`/`.js` rewrite keeps the trick working from
 * both source and built output.
 */
const importOAuthModule = (specifier: string): Promise<unknown> => {
  const runtimeSpecifier = import.meta.url.endsWith(".js")
    ? specifier.replace(/\.ts$/, ".js")
    : specifier;
  return import(runtimeSpecifier);
};

export type ProviderAuthPackageMode = "api-key" | "oauth";

/** Credential-free manifest facts passed to an optional provider factory. */
export interface ProviderAuthPackageContext {
  readonly provider: string;
  readonly name: string;
  readonly modes: readonly ProviderAuthPackageMode[];
}

/** One package-owned provider declaration discovered without importing code. */
export interface ProviderAuthPackageReference extends ProviderAuthPackageContext {
  readonly specifier: string;
}

export type ProviderAuthPackageFactory = (
  context: ProviderAuthPackageContext,
) => Provider | Promise<Provider>;

export type ProviderAuthPackageImporter = (specifier: string) => Promise<unknown>;

function packageDeclarationExport(module: unknown): unknown {
  if (typeof module !== "object" || module === null || Array.isArray(module)) return undefined;
  return (module as Readonly<Record<string, unknown>>)["default"];
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertPackageProvider(
  reference: ProviderAuthPackageReference,
  value: unknown,
): asserts value is Provider {
  if (
    !isRecord(value) ||
    typeof value["id"] !== "string" ||
    typeof value["name"] !== "string" ||
    !isRecord(value["auth"]) ||
    typeof value["getModels"] !== "function" ||
    typeof value["stream"] !== "function" ||
    typeof value["streamSimple"] !== "function"
  ) {
    throw new Error(`provider auth package: ${reference.provider} returned an invalid provider`);
  }
  const provider = value as unknown as Provider;
  if (
    (provider.auth.apiKey !== undefined && !isRecord(provider.auth.apiKey)) ||
    (provider.auth.oauth !== undefined && !isRecord(provider.auth.oauth)) ||
    (provider.auth.apiKey === undefined && provider.auth.oauth === undefined)
  ) {
    throw new Error(`provider auth package: ${reference.provider} returned invalid auth modes`);
  }
  if (provider.id !== reference.provider) {
    throw new Error(
      `provider auth package: declared ${reference.provider} but loaded ${provider.id}`,
    );
  }
  if (provider.name !== reference.name) {
    throw new Error(
      `provider auth package: ${reference.provider} name does not match its manifest`,
    );
  }
  const declared = new Set(reference.modes);
  if (provider.auth.apiKey !== undefined && !declared.has("api-key")) {
    throw new Error(`provider auth package: ${reference.provider} has an undeclared api-key mode`);
  }
  if (provider.auth.oauth !== undefined && !declared.has("oauth")) {
    throw new Error(`provider auth package: ${reference.provider} has an undeclared oauth mode`);
  }
  for (const mode of declared) {
    if (mode === "api-key" && provider.auth.apiKey === undefined) {
      throw new Error(`provider auth package: ${reference.provider} is missing its api-key mode`);
    }
    if (mode === "oauth" && provider.auth.oauth === undefined) {
      throw new Error(`provider auth package: ${reference.provider} is missing its oauth mode`);
    }
  }
}

/** Import and materialize one manifest-owned provider without passing credentials or a store. */
export async function loadProviderAuthPackage(
  reference: ProviderAuthPackageReference,
  importer: ProviderAuthPackageImporter = importOAuthModule,
): Promise<Provider> {
  if (
    reference.provider.trim() === "" ||
    reference.name.trim() === "" ||
    reference.specifier.trim() === "" ||
    reference.modes.length === 0 ||
    new Set(reference.modes).size !== reference.modes.length
  ) {
    throw new Error("provider auth package: invalid declaration reference");
  }
  const factory = packageDeclarationExport(await importer(reference.specifier));
  if (typeof factory !== "function") {
    throw new Error(`provider auth package: ${reference.provider} has no default factory`);
  }
  const context = Object.freeze({
    provider: reference.provider,
    name: reference.name,
    modes: Object.freeze([...reference.modes]),
  });
  const provider: unknown = await (factory as ProviderAuthPackageFactory)(context);
  assertPackageProvider(reference, provider);
  return provider;
}

type OAuthFlowLoaders = {
  anthropic: () => OAuthAuth | Promise<OAuthAuth>;
  openaiCodex: () => OAuthAuth | Promise<OAuthAuth>;
  githubCopilot: () => OAuthAuth | Promise<OAuthAuth>;
  openrouter: () => OAuthAuth | Promise<OAuthAuth>;
  kimiCoding: () => OAuthAuth | Promise<OAuthAuth>;
  xai: () => OAuthAuth | Promise<OAuthAuth>;
  radius: (options: { name: string; gateway: string }) => OAuthAuth | Promise<OAuthAuth>;
};

let bundledLoaders: OAuthFlowLoaders | undefined;

/** Registers statically bundled OAuth flows for standalone Bun binaries. */
export function registerBundledOAuthFlowLoaders(loaders: OAuthFlowLoaders): void {
  bundledLoaders = loaders;
}

export const loadOpenAICodexOAuth = async (): Promise<OAuthAuth> => {
  if (bundledLoaders) return bundledLoaders.openaiCodex();
  return ((await importOAuthModule("./openai-codex.ts")) as { openaiCodexOAuth: OAuthAuth })
    .openaiCodexOAuth;
};

export const loadAnthropicOAuth = async (): Promise<OAuthAuth> => {
  if (bundledLoaders) return bundledLoaders.anthropic();
  return ((await importOAuthModule("./anthropic.ts")) as { anthropicOAuth: OAuthAuth })
    .anthropicOAuth;
};

export const loadGitHubCopilotOAuth = async (): Promise<OAuthAuth> => {
  if (bundledLoaders) return bundledLoaders.githubCopilot();
  return ((await importOAuthModule("./github-copilot.ts")) as { githubCopilotOAuth: OAuthAuth })
    .githubCopilotOAuth;
};

export const loadOpenRouterOAuth = async (): Promise<OAuthAuth> => {
  if (bundledLoaders) return bundledLoaders.openrouter();
  return ((await importOAuthModule("./openrouter.ts")) as { openRouterOAuth: OAuthAuth })
    .openRouterOAuth;
};

export const loadKimiCodingOAuth = async (): Promise<OAuthAuth> => {
  if (bundledLoaders) return bundledLoaders.kimiCoding();
  return ((await importOAuthModule("./kimi-coding.ts")) as { kimiCodingOAuth: OAuthAuth })
    .kimiCodingOAuth;
};

export const loadXaiOAuth = async (): Promise<OAuthAuth> => {
  if (bundledLoaders) return bundledLoaders.xai();
  return ((await importOAuthModule("./xai.ts")) as { xaiOAuth: OAuthAuth }).xaiOAuth;
};

export const loadRadiusOAuth = async (options: {
  name: string;
  gateway: string;
}): Promise<OAuthAuth> => {
  if (bundledLoaders) return bundledLoaders.radius(options);
  return (
    (await importOAuthModule("./radius.ts")) as {
      createRadiusOAuth: (input: { name: string; gateway: string }) => OAuthAuth;
    }
  ).createRadiusOAuth(options);
};
