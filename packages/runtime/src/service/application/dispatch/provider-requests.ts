import { agentProvider, isBrowserLogin, isDeviceLogin } from "../../../providers/registry.ts";
import { AgentUserError } from "../../../providers/antigravity/agent.ts";
import { ProviderProbeError } from "../../../providers/_shared/probe.ts";
import { LoginFailure } from "../../../providers/_shared/login-failure.ts";
import { BinaryApprovalError, BinaryMissingError } from "../../../providers/antigravity/binary.ts";
import { apiKeyProviders, providerCatalogue } from "../../provider-accounts.ts";
import { modelTarget } from "../../provider-catalogue.ts";
import { catalogLimit } from "../../catalog-limit.ts";
import { modelSummary } from "../../provider-model-summary.ts";
import { parseProviderAuthRequest } from "../../../../../protocol/src/provider-auth-contract.ts";
import { tierProviderOf } from "../../../../../protocol/src/model-controls.ts";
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
        let narrowed: { notice: string; models: string[] } | undefined;
        // An account whose router allows fewer models than it serves the public says so.
        const narrowingOf = (credentialId: string): typeof narrowed => {
          const left = accounts.routerListings.narrowing(credentialId);
          return left === undefined ? undefined : { notice: left.notice, models: [...left.models] };
        };
        let selected;
        let agent;
        if (request.action === "agent") {
          const { runtime } = accounts.agent(request.provider);
          if (request.operation === "remove") await runtime.remove();
          else if (request.operation === "install" || request.operation === "update") {
            try {
              await runtime.install(
                request.version === "" || request.sha256 === ""
                  ? undefined
                  : { version: request.version, sha256: request.sha256 },
              );
            } catch (error) {
              if (!(error instanceof BinaryApprovalError))
                throw new AgentUserError(String(error instanceof Error ? error.message : error));
              agent = {
                state: (await runtime.status()).state,
                disclosure: error.disclosure,
                reason: error.message,
              };
            }
          }
          if (agent === undefined) {
            const found = await runtime.status();
            agent = {
              state: found.state,
              ...(found.state === "installed" ? { version: found.version } : {}),
              ...(request.operation === "disclose" ? { disclosure: await runtime.disclose() } : {}),
            };
          }
        } else if (request.action === "custom-file") {
          if (request.operation === "open") accounts.customFile.open();
          else if (request.operation === "reload") accounts.customFile.reload();
          updateAccountBindings();
        } else if (request.action === "begin") {
          const binding = accounts.binding(request.account);
          if (agentProvider(binding.provider) !== undefined) {
            const { runtime, signIns } = accounts.agent(binding.provider);
            if ((await runtime.status()).state !== "installed") throw new BinaryMissingError();
            const begun = await signIns.begin(connectionId, {
              provider: binding.provider,
              accountId: binding.accountId,
              model: binding.model,
              optionsJson: request.account.optionsJson,
            });
            challenge = { ...begun, callbackListening: false };
          } else if (
            binding.provider !== "anthropic" &&
            binding.provider !== "openai-codex" &&
            !isDeviceLogin(binding.provider) &&
            !isBrowserLogin(binding.provider)
          )
            return rpcError(call, -32602, "Select a subscription provider");
          else
            challenge = await accounts.auth.begin(
              connectionId,
              binding.provider,
              binding,
              request.account.method,
            );
        } else if (request.action === "api-key") {
          if (
            request.account.provider === "anthropic" ||
            request.account.provider === "openai-codex"
          )
            return rpcError(call, -32602, "Select the separate API-billed provider");
          const first = await accounts.verifyKey(request.account, request.apiKey);
          // An account with no model yet starts on the first the key lists; sign-in offers the rest.
          // A host that lists nothing starts on its one built-in model.
          const model =
            request.account.model || first || modelTarget(request.account.provider)?.defaultModel;
          if (!model) throw new LoginFailure("Name the model this account should use");
          const saved = accounts.saveCredential({ ...request.account, model }, request.apiKey);
          updateAccountBindings();
          // A key that just worked lists its models in the same answer, so sign-in can pick one.
          const listed = await accounts.models(saved.id).catch(() => undefined);
          const reachable = listed?.[0]?.id;
          // With no model asked for, the account starts on the first the key can reach: an account
          // whose provider settings narrow the list may not allow the provider's usual default.
          if (!request.account.model && reachable !== undefined && reachable !== model) {
            selected = accounts.useModel(saved.id, reachable);
            updateAccountBindings();
          }
          models = listed?.map((entry) =>
            modelSummary(entry, ctx.requestTuning?.contextWindows, {
              provider: tierProviderOf(saved.binding.provider),
              tuning: ctx.requestTuning,
            }),
          );
          narrowed = narrowingOf(saved.id);
        } else if (request.action === "finish") {
          const signIns = accounts.agentSignInsOf(request.loginId);
          if (signIns === undefined)
            await accounts.auth.finish(connectionId, request.loginId, request.code);
          else
            try {
              await signIns.finish(connectionId, request.loginId, (account, model) =>
                accounts.saveAgentAccount(account, model),
              );
            } catch (error) {
              throw new AgentUserError(
                `Antigravity sign-in did not finish: ${error instanceof Error ? error.message : "unknown error"}`,
              );
            }
          updateAccountBindings();
        } else if (request.action === "cancel") {
          const signIns = accounts.agentSignInsOf(request.loginId);
          if (signIns === undefined) accounts.auth.cancel(connectionId, request.loginId);
          else signIns.cancel(connectionId, request.loginId);
        } else if (request.action === "logout") {
          accounts.auth.logout(request.credentialId);
          updateAccountBindings();
        } else if (request.action === "models") {
          const { provider } = accounts.auth.store.get(request.credentialId).binding;
          const tierProvider = tierProviderOf(provider);
          const listed = await accounts.models(request.credentialId);
          models = listed.map((model) =>
            modelSummary(model, ctx.requestTuning?.contextWindows, {
              provider: tierProvider,
              tuning: ctx.requestTuning,
            }),
          );
          narrowed =
            narrowingOf(request.credentialId) ??
            (await catalogLimit(accounts, request.credentialId, listed));
        } else if (request.action === "use-model") {
          selected = accounts.useModel(request.credentialId, request.model);
          updateAccountBindings();
        }
        return response(call, {
          accounts: accounts.auth.accounts(),
          providers: apiKeyProviders(),
          catalogue: providerCatalogue(accounts.legacyNotice(), accounts.disabledProviders),
          storage: {
            kind: accounts.auth.store.protection.storage,
            ...(accounts.auth.store.protection.warning === undefined
              ? {}
              : { warning: accounts.auth.store.protection.warning }),
          },
          ...(challenge ? { challenge } : {}),
          ...(models ? { models } : {}),
          ...(narrowed ? { narrowed } : {}),
          ...(selected ? { selected } : {}),
          ...(agent ? { agent } : {}),
          customFile: accounts.customFile.status(),
        });
      } catch (error) {
        // The agent's install and sign-in, and a probe that only names its failure kind, say what went wrong; the rest stays withheld.
        if (
          error instanceof BinaryMissingError ||
          error instanceof AgentUserError ||
          error instanceof LoginFailure ||
          error instanceof ProviderProbeError
        )
          return rpcError(call, -32602, error.message);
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
      if (accounts.isDisabled(credentialReference))
        return response(call, { credentialReference, modelReference, status: "unavailable" });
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
    case "client.profile.providerBindings.list": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      const off = accounts.disabledCredentials();
      return response(call, {
        bindings: providerBindingSummaries(
          providers.filter((provider) => !off.has(provider.credentialReference)),
        ),
      });
    }
    default:
      return UNHANDLED;
  }
}
