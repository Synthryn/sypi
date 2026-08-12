import { type SettingItem } from "@synthryn/sypi-tui";
import { isModelsJsonDocument, type ModelsJsonDocument } from "../../../core/model-config.ts";
import type { SettingsConfig } from "./settings-config.ts";
import {
  DebugEnvironmentComponent,
  DebugLogComponent,
  DebugRuntimeComponent,
} from "./settings-debug.ts";
import { SettingsDocumentEditorComponent } from "./settings-document.ts";

function modelsDocumentSummary(document: ModelsJsonDocument): string {
  const providerCount = Object.keys(document.providers).length;
  const modelCount = Object.values(document.providers).reduce(
    (total, provider) =>
      total + (provider.models?.length ?? 0) + Object.keys(provider.modelOverrides ?? {}).length,
    0,
  );
  return `${providerCount} provider${providerCount === 1 ? "" : "s"} · ${modelCount} custom model${modelCount === 1 ? "" : "s"}`;
}

/** Rows for core controls whose persistence seam is optional in test hosts. */
export function settingsCoreRows(config: SettingsConfig): SettingItem[] {
  const rows: SettingItem[] = [];
  const modelsDocument = config.modelsDocument;
  const debug = config.debug;
  if (debug !== undefined) {
    rows.push({
      id: "debug-mode",
      label: "debug mode",
      description:
        "enable richer debug captures and keep the debug tab ready; SYPI_DEBUG=1 turns it on for this launch",
      searchTerms: "debug diagnostics environment variables runtime log instrumentation",
      currentValue: debug.enabled ? "true" : "false",
      values: ["true", "false"],
      onChange: (value: string) => debug.setEnabled(value === "true"),
    });
    rows.push(
      {
        id: "debug-log",
        label: "write debug log",
        description:
          "capture the current terminal render, runtime facts, safe environment flags, and session messages when debug mode is on",
        searchTerms: "debug report terminal render session log",
        currentValue: "open",
        values: ["open"],
        submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
          new DebugLogComponent(debug.writeLog, debug.onNotice, () => done()),
      },
      {
        id: "debug-environment",
        label: "environment variables",
        description:
          "inspect allowlisted process flags and provider-variable presence; credential-shaped values stay masked",
        searchTerms: "env env var api key token offline timing profile motion",
        currentValue: "inspect",
        values: ["inspect"],
        submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
          new DebugEnvironmentComponent(debug.readEnvironment, () => done()),
      },
      {
        id: "debug-runtime",
        label: "runtime snapshot",
        description:
          "inspect live process, session, model, terminal, settings, and feature-flag facts",
        searchTerms: "runtime process session model terminal settings flags",
        currentValue: "inspect",
        values: ["inspect"],
        submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
          new DebugRuntimeComponent(debug.readRuntime, () => done()),
      },
    );
  }
  if (modelsDocument !== undefined) {
    rows.push({
      id: "model-catalog",
      label: "custom model definitions",
      description:
        "edit provider endpoints, custom models, routing, compatibility, pricing, and headers; credentials stay masked and are preserved",
      searchTerms:
        "models json custom provider endpoint base url api headers routing compatibility pricing",
      group: "provider definitions",
      currentValue: modelsDocumentSummary(modelsDocument.read()),
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new SettingsDocumentEditorComponent({
          tui: modelsDocument.editor.tui,
          keybindings: modelsDocument.editor.keybindings,
          externalEditorCommand: modelsDocument.editor.externalEditorCommand,
          title: "custom model definitions · JSON",
          value: modelsDocument.read(),
          onSave: (value) => {
            if (!isModelsJsonDocument(value)) {
              modelsDocument.onNotice(
                "models: edited model catalog does not match models.json schema",
                "error",
              );
              return;
            }
            try {
              modelsDocument.write(value);
              modelsDocument.onNotice("models: saved custom model definitions", "info");
              done();
            } catch (error: unknown) {
              modelsDocument.onNotice(
                error instanceof Error ? error.message : String(error),
                "error",
              );
            }
          },
          onCancel: () => done(),
          onNotice: modelsDocument.onNotice,
        }),
    });
  }

  const motion = config.motion;
  if (motion !== undefined) {
    rows.push({
      id: "motion",
      label: "motion",
      description:
        "animation budget for live UI and onboarding; environment overrides (NO_MOTION or SYPI_MOTION) still win; applies on next launch",
      searchTerms: "animation reduced motion accessibility none full",
      currentValue: motion.currentValue,
      values: ["full", "reduced", "none"],
      onChange: (value: string) => {
        if (value === "full" || value === "reduced" || value === "none") motion.set(value);
      },
    });
  }

  const discovery = config.discovery;
  if (discovery !== undefined) {
    rows.push(
      {
        id: "discovery-enabled",
        label: "resource discovery",
        description:
          "discover skills, MCP servers, commands, and tools from the configured user/project sources",
        searchTerms: "discovery skills mcp commands tools resources",
        currentValue: discovery.current.enabled ? "true" : "false",
        values: ["true", "false"],
        onChange: (value: string) => discovery.setEnabled(value === "true"),
      },
      {
        id: "discovery-untrusted",
        label: "untrusted discovery",
        description:
          "allow external project resources before the project has been trusted; keep off unless the workspace is controlled",
        searchTerms: "discovery untrusted project resources security",
        currentValue: discovery.current.allowUntrusted ? "true" : "false",
        values: ["true", "false"],
        onChange: (value: string) => discovery.setAllowUntrusted(value === "true"),
      },
    );
  }
  return rows;
}
