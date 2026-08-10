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
  readonly models: readonly FirstRunProviderModel[];
}

export interface FirstRunProviderCatalog {
  readonly providers: readonly FirstRunProvider[];
}

/** Credentialless catalog and authorization boundary shared by startup and in-session setup. */
export interface FirstRunProviderRoute {
  catalog(allowNetwork: boolean): Promise<FirstRunProviderCatalog>;
  authorize(provider: string, interaction: AuthInteraction): Promise<void>;
}

type FirstRunProviderRuntime = Pick<
  ModelRuntime,
  "getAvailableSnapshot" | "getModels" | "getProvider" | "getProviders" | "login" | "refresh"
>;

export function firstRunProviderCatalog(runtime: FirstRunProviderRuntime): FirstRunProviderCatalog {
  const availableProviders = new Set(runtime.getAvailableSnapshot().map((model) => model.provider));
  return {
    providers: runtime.getProviders().map((provider) => {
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
    async authorize(provider, interaction) {
      const candidate = runtime.getProvider(provider);
      if (candidate === undefined) throw new Error(`provider: ${provider} is unavailable`);
      const type = candidate.auth.oauth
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
