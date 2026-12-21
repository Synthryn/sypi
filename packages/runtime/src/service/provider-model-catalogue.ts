import type { ProviderModelInfo } from "../providers/_shared/model-info.ts";
import type { ProviderAccounts } from "./provider-accounts.ts";
import { dialectReasoning } from "../../../protocol/src/model-controls.ts";
import type { modelTarget } from "./provider-catalogue.ts";
import { listChatProviderModels } from "../providers/_shared/chat-provider.ts";
import { bearerToken } from "../providers/_shared/credentials.ts";
import { captureRouteSettings, splitRouteOptions } from "../providers/_shared/native-provider.ts";
import { chatProvider, hostTransport, nativeProvider } from "../providers/registry.ts";
import { isKeyless } from "./provider-key-check.ts";

/** The models the catalogs and `listed` (when given) say a provider serves, with the dialect's reasoning. */
export async function catalogued(
  accounts: Pick<ProviderAccounts, "catalogs" | "modelSources" | "offline">,
  provider: string,
  target: NonNullable<ReturnType<typeof modelTarget>>,
  listed: ProviderModelInfo[] | undefined,
  signal: AbortSignal | undefined,
): Promise<ProviderModelInfo[]> {
  const models = await accounts.catalogs.resolve({
    providerId: provider,
    keys: target.catalogs,
    listed,
    defaultModel: target.defaultModel,
    sources: accounts.modelSources,
    offline: accounts.offline,
    ...(signal === undefined ? {} : { signal }),
  });
  return models.map((model) => ({
    ...model,
    reasoning: dialectReasoning(target.family, model.reasoning),
  }));
}

/**
 * What a chat or native host lists for an account; `live` is false when it fell back to its declared
 * models. `models` is undefined when it declares none either; `undefined` as a whole means no descriptor.
 */
export async function listHostModels(
  auth: ProviderAccounts["auth"],
  fetcher: typeof fetch,
  id: string,
  provider: string,
  signal: AbortSignal | undefined,
): Promise<{ models: ProviderModelInfo[] | undefined; live: boolean } | undefined> {
  const descriptor = chatProvider(provider) ?? nativeProvider(provider);
  if (descriptor === undefined) return undefined;
  const record = await auth.credential(id);
  const host = hostTransport(provider);
  if (host?.listModels !== undefined) {
    const token = bearerToken(record.secret) ?? "";
    const models = await host.listModels({ token, fetcher, signal });
    return { models, live: true };
  }
  // A host whose address carries account settings lists from that address.
  const listing =
    host?.modelsUrl === undefined
      ? descriptor
      : {
          ...descriptor,
          modelsUrl: host.modelsUrl(
            captureRouteSettings(host, splitRouteOptions(record.binding.optionsJson).route),
          ),
        };
  const models = await listChatProviderModels(
    listing,
    isKeyless(record.binding) ? "" : (bearerToken(record.secret) ?? ""),
    fetcher,
    signal,
    chatProvider(provider)?.headers?.(record.binding.accountId),
  );
  return {
    models: models && [...models],
    live: models !== undefined && models !== listing.declared,
  };
}
