import type { AuthInteraction } from "@synthryn/sypi-ai";
import type { ModelRuntime } from "./model-runtime.ts";

export type FirstRunAuthorization = "oauth" | "api_key";

export interface FirstRunProviderModel {
  readonly provider: string;
  readonly model: string;
}

export interface FirstRunProvider {
  readonly id: string;
  readonly name: string;
  readonly configured: boolean;
  readonly authorization?: FirstRunAuthorization;
  readonly authorizations?: readonly FirstRunAuthorization[];
  readonly models: readonly FirstRunProviderModel[];
}

export interface FirstRunProviderCatalog {
  readonly providers: readonly FirstRunProvider[];
}

/** Credentialless catalog and authorization boundary shared by startup and in-session setup. */
export interface FirstRunProviderRoute {
  catalog(allowNetwork: boolean): Promise<FirstRunProviderCatalog>;
  authorize(
    provider: string,
    interaction: AuthInteraction,
    authorization?: FirstRunAuthorization,
  ): Promise<void>;
}

export function firstRunProviderAuthorizations(
  provider: Pick<FirstRunProvider, "authorization" | "authorizations">,
): readonly FirstRunAuthorization[] {
  const authorizations = provider.authorizations;
  if (authorizations !== undefined && authorizations.length > 0) return authorizations;
  return provider.authorization === undefined ? [] : [provider.authorization];
}

type FirstRunProviderRuntime = Pick<
  ModelRuntime,
  "getAvailableSnapshot" | "getModels" | "getProvider" | "getProviders" | "login" | "refresh"
>;

export function firstRunProviderCatalog(runtime: FirstRunProviderRuntime): FirstRunProviderCatalog {
  const availableProviders = new Set(runtime.getAvailableSnapshot().map((model) => model.provider));
  return {
    providers: runtime.getProviders().map((provider) => {
      const authorizations: FirstRunAuthorization[] = [];
      if (provider.auth.apiKey?.login) authorizations.push("api_key");
      if (provider.auth.oauth) authorizations.push("oauth");
      const authorization: FirstRunAuthorization | undefined = provider.auth.oauth
        ? "oauth"
        : provider.auth.apiKey?.login
          ? "api_key"
          : undefined;
      return {
        id: provider.id,
        name: provider.name,
        configured: availableProviders.has(provider.id),
        ...(authorization === undefined ? {} : { authorization }),
        ...(authorizations.length === 0 ? {} : { authorizations }),
        models: runtime
          .getModels(provider.id)
          .map((model) => ({ provider: model.provider, model: model.id })),
      };
    }),
  };
}

/** Use the native runtime for setup without requiring an extension or preconfigured credential. */
export function createFirstRunProviderRoute(
  runtime: FirstRunProviderRuntime,
): FirstRunProviderRoute {
  return {
    async catalog(allowNetwork) {
      const refreshed = await runtime.refresh({ allowNetwork });
      if (allowNetwork && refreshed.errors.size > 0) {
        throw new Error("provider: optional catalog discovery failed");
      }
      return firstRunProviderCatalog(runtime);
    },
    async authorize(provider, interaction, requestedAuthorization) {
      const candidate = runtime.getProvider(provider);
      if (candidate === undefined) throw new Error(`provider: ${provider} is unavailable`);
      const available = firstRunProviderAuthorizations({
        authorizations: [
          ...(candidate.auth.apiKey?.login ? (["api_key"] as const) : []),
          ...(candidate.auth.oauth ? (["oauth"] as const) : []),
        ],
      });
      const type =
        requestedAuthorization !== undefined && available.includes(requestedAuthorization)
          ? requestedAuthorization
          : candidate.auth.oauth
            ? "oauth"
            : candidate.auth.apiKey?.login
              ? "api_key"
              : undefined;
      if (type === undefined) {
        throw new Error(`provider: ${candidate.name} has no interactive authorization`);
      }
      await runtime.login(provider, type, interaction);
    },
  };
}
