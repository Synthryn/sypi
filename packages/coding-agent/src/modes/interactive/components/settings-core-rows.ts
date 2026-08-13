import { type SettingItem } from "@synthryn/sypi-tui";
import { isModelsJsonDocument, type ModelsJsonDocument } from "../../../core/model-config.ts";
import type { SettingsConfig } from "./settings-config.ts";
import {
  DebugCopyComponent,
  DebugEnvironmentComponent,
  DebugHealthComponent,
  DebugLogComponent,
  DebugProvenanceComponent,
  DebugRenderProbeComponent,
  DebugRuntimeComponent,
  DebugSectionComponent,
  DebugTraceComponent,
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
    const sectionRow = (
      id: string,
      label: string,
      description: string,
      searchTerms: string,
      group: string,
      sectionTitle: string,
    ): SettingItem => ({
      id,
      label,
      description,
      searchTerms,
      group,
      currentValue: "inspect",
      values: ["inspect"],
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new DebugSectionComponent(
          label,
          description,
          () => debug.readRuntime().find((section) => section.title === sectionTitle),
          () => done(),
        ),
    });
    rows.push({
      id: "debug-mode",
      label: "debug mode",
      description:
        "enable richer debug captures and show the debug tab immediately; SYPI_DEBUG=1 turns it on for this launch",
      searchTerms: "debug diagnostics environment variables runtime log instrumentation",
      currentValue: debug.isEnabled() ? "true" : "false",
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
      sectionRow(
        "debug-usage",
        "usage and tokens",
        "inspect token buckets, cost, cache hit rate, and cumulative cache waste",
        "usage tokens cost cache input output billed waste economics",
        "usage",
        "usage",
      ),
      sectionRow(
        "debug-context",
        "context pressure",
        "inspect context fill, prompt assembly counts, compaction uncertainty, and cache-audit findings",
        "context prompt window fill compaction system prompt skills cache audit pressure",
        "context",
        "context",
      ),
      sectionRow(
        "debug-tool-results",
        "tool-result pipeline",
        "inspect truncation, condensation, lossiness, token savings, and active result limits",
        "tool result output truncation condensation lossy tokens bytes mcp search web",
        "tool results",
        "tool results",
      ),
      sectionRow(
        "debug-session-storage",
        "session storage",
        "inspect append-only entry health, tree links, compactions, retries, and file persistence",
        "session storage persistence jsonl entries branch tree orphan compaction retry",
        "session storage",
        "session storage",
      ),
      sectionRow(
        "debug-resources",
        "resource inventory",
        "inspect loaded skills, prompt templates, themes, context files, and discovery diagnostics",
        "resources skills prompts themes agents discovery diagnostics disabled",
        "resources",
        "resources",
      ),
      sectionRow(
        "debug-extensions",
        "extension registry",
        "inspect extension registrations, contribution counts, source scope, and load failures",
        "extensions registry tools commands flags shortcuts settings handlers source load errors",
        "extensions",
        "extensions",
      ),
      sectionRow(
        "debug-permissions",
        "permission posture",
        "inspect authority posture, ceilings, bypass state, trust, and untrusted-content quarantine",
        "permissions authority posture ceiling bypass trust quarantine taint security",
        "permissions",
        "permissions",
      ),
      sectionRow(
        "debug-audit",
        "audit activity",
        "inspect aggregate tool-gate, extension, provider-hook, and posture activity without raw arguments",
        "audit activity gates approvals denials exec provider hooks posture security",
        "audit",
        "audit",
      ),
      sectionRow(
        "debug-network",
        "network posture",
        "inspect offline mode, transport, proxy presence, timeouts, model readiness, and catalog errors",
        "network offline transport proxy timeout websocket provider model catalog",
        "network",
        "network",
      ),
      sectionRow(
        "debug-subagents",
        "subagent activity",
        "inspect active worker heartbeats, throughput, agent identity, and completion counts",
        "subagents workers heartbeat throughput tokens active completion background",
        "subagents",
        "subagents",
      ),
      sectionRow(
        "debug-lifecycle",
        "event history",
        "inspect bounded lifecycle event counts, statuses, active spans, and retained trace health",
        "events history lifecycle trace status active errors warnings retention",
        "lifecycle",
        "lifecycle",
      ),
      sectionRow(
        "debug-recovery",
        "recovery guidance",
        "see the highest-signal next probe from settings, model, resource, retry, and compaction state",
        "recovery next step blocker retry compaction fallback diagnostics report",
        "recovery",
        "recovery",
      ),
      {
        id: "debug-health",
        label: "run health check",
        description:
          "rerun pass, warn, and fail checks for state, settings, trust, auth, persistence, resources, and the terminal",
        searchTerms: "health doctor check pass warn fail setup auth trust persistence",
        group: "health",
        currentValue: "run",
        values: ["run"],
        submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
          new DebugHealthComponent(debug.readHealth, () => done()),
      },
      {
        id: "debug-trace",
        label: "last-turn trace",
        description:
          "inspect bounded lifecycle, retry, tool, and compaction timings without prompt or tool content",
        searchTerms: "trace timing turn lifecycle retry tool compaction latency content free",
        group: "trace",
        currentValue: "inspect",
        values: ["inspect"],
        submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
          new DebugTraceComponent(debug.readTrace, () => done()),
      },
      {
        id: "debug-provenance",
        label: "effective configuration",
        description:
          "see why the current model, behavior, resilience, and safety values won across profile, settings, environment, and defaults",
        searchTerms:
          "config configuration provenance source effective profile settings environment default",
        group: "configuration",
        currentValue: "inspect",
        values: ["inspect"],
        submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
          new DebugProvenanceComponent(debug.readProvenance, () => done()),
      },
      {
        id: "debug-copy-safe-report",
        label: "copy safe report",
        description:
          "copy masked environment, runtime, provider, and render facts without session messages",
        searchTerms: "debug copy clipboard report safe masked environment runtime",
        group: "debug capture",
        currentValue: "open",
        values: ["open"],
        submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
          new DebugCopyComponent(debug.copySafeReport, debug.onNotice, () => done()),
      },
      sectionRow(
        "debug-terminal",
        "terminal capabilities",
        "inspect TTY, alternate-screen, Kitty keyboard, color, size, and terminal identity facts",
        "terminal tty alternate screen kitty keyboard color term term program",
        "terminal",
        "terminal",
      ),
      {
        id: "debug-render",
        label: "render probe",
        description:
          "measure visible widths, line count, blank rows, and overflow risk for the current surface",
        searchTerms: "render width overflow clipping rows terminal probe",
        group: "terminal",
        currentValue: "inspect",
        values: ["inspect"],
        submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
          new DebugRenderProbeComponent(debug.readRenderProbe, () => done()),
      },
      sectionRow(
        "debug-session",
        "session state",
        "inspect message roles, queue mode, context capture, streaming, and tool-result state",
        "session messages queue streaming context tools results steering follow up",
        "session",
        "session",
      ),
      sectionRow(
        "debug-providers",
        "provider readiness",
        "inspect provider inventory, model counts, auth presence, OAuth mode, and model errors",
        "provider model auth api key oauth available error readiness",
        "providers",
        "providers",
      ),
      sectionRow(
        "debug-paths",
        "paths and files",
        "inspect state, settings, auth, model, session, and debug-log paths with file status",
        "path file state settings auth models sessions debug log exists size",
        "paths",
        "paths",
      ),
      sectionRow(
        "debug-tools",
        "tools and extensions",
        "inspect active tool names, tool-result ledger size, and runtime generation",
        "tools extensions active ledger runtime generation",
        "tools",
        "tools",
      ),
      sectionRow(
        "debug-diagnostics",
        "startup diagnostics",
        "inspect non-fatal runtime, provider, and extension diagnostics collected at startup",
        "diagnostics startup warnings errors extension provider",
        "startup",
        "diagnostics",
      ),
      sectionRow(
        "debug-performance",
        "process performance",
        "inspect uptime, memory, CPU, and resource counters without capturing content",
        "performance memory heap rss cpu uptime resource",
        "performance",
        "performance",
      ),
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
