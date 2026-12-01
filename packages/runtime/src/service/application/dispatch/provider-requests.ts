import { isBrowserLogin, isDeviceLogin } from "../../../providers/registry.ts";
import { API_KEY_PROVIDERS, modelSummary, providerCatalogue } from "../../provider-accounts.ts";
import { parseProviderAuthRequest } from "../../../../../protocol/src/provider-auth-contract.ts";
import { readReportedModels } from "../../../providers/_shared/model-catalogue.ts";
import { rpcError, response, objectParams, identifier } from "../rpc-frames.ts";
import { providerBindingForReferences, providerBindingSummaries } from "../provider-binding.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleProviderRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId } = rpcRequest;
  const { accounts, updateAccountBindings, providers, modelCatalogueControllers } = ctx;
  switch (call.method) {
    case "client.provider.auth": {
      try {
        const request = parseProviderAuthRequest(call.params);
        let challenge;
        let models;
        let selected;
        if (request.action === "begin") {
          const binding = accounts.binding(request.account);
          if (
            binding.provider !== "anthropic" &&
            binding.provider !== "openai-codex" &&
            !isDeviceLogin(binding.provider) &&
            !isBrowserLogin(binding.provider)
          )
            return rpcError(call, -32602, "Select a subscription provider");
          challenge = await accounts.auth.begin(connectionId, binding.provider, binding);
        } else if (request.action === "api-key") {
          if (
            request.account.provider === "anthropic" ||
            request.account.provider === "openai-codex"
          )
            return rpcError(call, -32602, "Select the separate API-billed provider");
          accounts.saveCredential(request.account, request.apiKey);
          updateAccountBindings();
        } else if (request.action === "finish") {
          await accounts.auth.finish(connectionId, request.loginId, request.code);
          updateAccountBindings();
        } else if (request.action === "cancel") {
          accounts.auth.cancel(connectionId, request.loginId);
        } else if (request.action === "logout") {
          accounts.auth.logout(request.credentialId);
          updateAccountBindings();
        } else if (request.action === "models") {
          models = (await accounts.models(request.credentialId)).map(modelSummary);
        } else if (request.action === "use-model") {
          selected = accounts.useModel(request.credentialId, request.model);
          updateAccountBindings();
        }
        return response(call, {
          accounts: accounts.auth.accounts(),
          providers: API_KEY_PROVIDERS,
          catalogue: providerCatalogue(),
          storage: {
            kind: accounts.auth.store.protection.storage,
            ...(accounts.auth.store.protection.warning === undefined
              ? {}
              : { warning: accounts.auth.store.protection.warning }),
          },
          ...(challenge ? { challenge } : {}),
          ...(models ? { models } : {}),
          ...(selected ? { selected } : {}),
        });
      } catch {
        return rpcError(
          call,
          -32602,
          "Provider login failed; check input or login again (details withheld)",
        );
      }
    }
    case "client.provider.models.list": {
      const params = objectParams(call.params, ["credentialReference", "modelReference"]);
      if (
        !params ||
        !identifier(params["credentialReference"]) ||
        !identifier(params["modelReference"])
      )
        return rpcError(call, -32602, "invalid provider binding selection");
      const { credentialReference, modelReference } = params;
      const selected = providerBindingForReferences(credentialReference, modelReference, providers);
      const identity = { credentialReference, modelReference };
      const family =
        selected?.kind === "messages" || selected?.kind === "generate-content"
          ? "service" in selected.selection && selected.selection.service !== undefined
            ? undefined
            : selected.kind
          : selected &&
              (selected.kind === undefined || selected.kind === "responses") &&
              (selected.selection.service === undefined || selected.selection.service === "openai")
            ? "responses"
            : undefined;
      if (!selected || !family) return response(call, { ...identity, status: "unavailable" });
      const apiKey = selected.selection.apiKey;
      const fetcher = selected.fetcher;
      const credentials = providers.map((item) => item.selection.apiKey);
      const controller = new AbortController();
      modelCatalogueControllers.add(controller);
      try {
        const catalogue = await readReportedModels(
          apiKey,
          credentials,
          fetcher,
          controller.signal,
          family,
        );
        return response(call, { ...identity, ...catalogue });
      } finally {
        modelCatalogueControllers.delete(controller);
      }
    }
    case "client.profile.providerBindings.list":
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      return response(call, { bindings: providerBindingSummaries(providers) });
    default:
      return UNHANDLED;
  }
}
