import { join } from "node:path";
import {
  readEditableModelsJsonDocument,
  writeEditableModelsJsonDocument,
} from "../../core/models-json-settings.ts";
import type { SettingsConfig } from "./components/settings-config.ts";
import type { InteractiveSettingsHost } from "./interactive-settings.ts";

type InteractiveModelSettings = Pick<
  SettingsConfig,
  "models" | "modelsDocument" | "motion" | "discovery"
>;

export function createInteractiveModelSettings(
  host: InteractiveSettingsHost,
  onLoginProvider: (providerId: string) => void,
): InteractiveModelSettings {
  const modelsJsonPath = join(host.runtimeHost.services.agentDir, "models.json");
  return {
    models: {
      ...(host.session.model === undefined
        ? {}
        : { active: { provider: host.session.model.provider, id: host.session.model.id } }),
      source: {
        snapshot: () =>
          host.session.modelRuntime.getAvailableSnapshot().map((model) => ({
            provider: model.provider,
            id: model.id,
            label: model.name || model.id,
            contextWindow: model.contextWindow,
            cost: { input: model.cost.input, output: model.cost.output },
            reasoning: model.reasoning,
            input: model.input,
          })),
        refresh: async ({ signal }) => {
          const result = await host.session.modelRuntime.refresh({ signal });
          const errors = [...result.errors]
            .map(
              ([provider, error]) =>
                `${provider}: ${error instanceof Error ? error.message : String(error)}`,
            )
            .join("; ");
          return {
            models: host.session.modelRuntime.getAvailableSnapshot().map((model) => ({
              provider: model.provider,
              id: model.id,
              label: model.name || model.id,
              contextWindow: model.contextWindow,
              cost: { input: model.cost.input, output: model.cost.output },
              reasoning: model.reasoning,
              input: model.input,
            })),
            ...(errors ? { error: errors } : {}),
          };
        },
      },
      providers: host.session.modelRuntime.getProviders().map((provider) => ({
        id: provider.id,
        label: provider.name,
        configured: host.session.modelRuntime.hasConfiguredAuth(provider.id),
        auth:
          [
            ...(provider.auth.oauth === undefined ? [] : ["oauth"]),
            ...(provider.auth.apiKey === undefined ? [] : ["api key or environment"]),
          ].join(" or ") || "external auth",
        modelCount: host.session.modelRuntime.getModels(provider.id).length,
        loginAvailable: provider.auth.oauth !== undefined || provider.auth.apiKey !== undefined,
      })),
      loginProvider: (providerId) => {
        onLoginProvider(providerId);
      },
      select: async ({ provider, id }) => {
        const model = host.session.modelRuntime
          .getAvailableSnapshot()
          .find((candidate) => candidate.provider === provider && candidate.id === id);
        if (model === undefined)
          throw new Error("model is no longer available; refresh models and retry");
        await host.session.setModel(model);
        host.updateEditorBorderColor();
      },
    },
    modelsDocument: {
      read: () => {
        try {
          return readEditableModelsJsonDocument(modelsJsonPath);
        } catch (error: unknown) {
          host.showWarning(error instanceof Error ? error.message : String(error));
          return { providers: {} };
        }
      },
      write: (document) => {
        writeEditableModelsJsonDocument(modelsJsonPath, document);
        void host.session.modelRuntime
          .refresh({ allowNetwork: false })
          .then((result) => {
            if (result.errors.size > 0) {
              const errors = [...result.errors.values()]
                .map((error) => (error instanceof Error ? error.message : String(error)))
                .join("; ");
              host.showWarning(`models: catalog reload failed: ${errors}`);
              return undefined;
            }
            host.showStatus("models: custom catalog reloaded");
            return undefined;
          })
          .catch((error: unknown) => {
            host.showError(error instanceof Error ? error.message : String(error));
          });
      },
      editor: {
        tui: host.ui,
        keybindings: host.keybindings,
        externalEditorCommand: host.settingsManager.getExternalEditorCommand(),
      },
      onNotice: (message, level) => host.showExtensionNotify(message, level),
    },
    motion: {
      currentValue: host.settingsManager.getMotionLevel(),
      set: (level) => {
        host.settingsManager.setMotionLevel(level);
        host.showStatus(`settings: motion set to ${level}; restart to apply it everywhere`);
      },
    },
    discovery: {
      current: host.settingsManager.getDiscoverySettings(),
      setEnabled: (enabled) => host.settingsManager.setDiscoveryEnabled(enabled),
      setAllowUntrusted: (allowUntrusted) =>
        host.settingsManager.setDiscoveryAllowUntrusted(allowUntrusted),
    },
  };
}
