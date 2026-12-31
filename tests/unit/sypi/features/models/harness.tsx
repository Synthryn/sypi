import { afterEach } from "vitest";
import type { ModelRole } from "../../../../../packages/protocol/src/model-controls.ts";
import type { RoleBinding } from "../../../../../apps/sypi/src/config/domains/model-roles.ts";
import type {
  ModelEntry,
  ModelsSource,
  ProviderEntry,
} from "../../../../../apps/sypi/src/runtime/models.ts";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { modelsFeature } from "../../../../../apps/sypi/src/features/models/index.tsx";

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
  copySink.current = undefined;
});

export const entry = (
  provider: string,
  providerLabel: string,
  name: string,
  extra: Partial<ModelEntry> = {},
): ModelEntry => ({
  key: `credential-${provider}/${name.toLowerCase().replaceAll(" ", "-")}`,
  credentialId: `credential-${provider}`,
  provider,
  providerLabel,
  billing: "API billing",
  model: name.toLowerCase().replaceAll(" ", "-"),
  name,
  contextWindow: null,
  maxOutputTokens: null,
  tools: null,
  vision: null,
  efforts: [],
  thinking: [],
  pricing: null,
  ...extra,
});

export const GROQ_LARGE = entry("groq", "Groq", "Groq Large", {
  contextWindow: 128_000,
  efforts: ["low", "high"],
  vision: true,
});
export const GROQ_SMALL = entry("groq", "Groq", "Groq Small", {
  contextWindow: 32_000,
  pricing: { input: 0.1, output: 0.4 },
});
export const ALPHA_ONE = entry("alpha", "Alpha", "Alpha One");

export const account = (provider: string, model: string) => ({
  credentialId: `credential-${provider}`,
  accountId: "default",
  model,
  billing: "API billing" as const,
});

export const provider = (
  id: string,
  label: string,
  flow: ProviderEntry["flow"],
  accounts: ProviderEntry["accounts"] = [],
  extra: Partial<ProviderEntry> = {},
): ProviderEntry => ({ id, flow, label, requires: [], secretOptional: false, accounts, ...extra });

export const AGENT_RELEASE = {
  version: "1.5.2",
  platform: "darwin-aarch64",
  sourceUrl: "https://dl.example/agent-1.5.2.zip",
  registryUrl: "https://registry.example/registry.json",
  sizeBytes: 52_428_800,
  sha256: "ab".repeat(32),
  verification: "SHA-256 of the archive as published, checked before anything is unpacked",
  location: "/state/agents/agent-host/1.5.2",
  license: "proprietary",
  runs: "./agent_server",
  executes: "The agent edits files and runs commands itself in your working directory.",
};

/**
 * Two signed-in providers with models, and one of each way to sign in to the others.
 * `staleUpdate`: an agent already installed whose published release changed after it was shown.
 */
export function seededSource(
  refuse: Parameters<typeof inMemoryModels>[0]["refuse"] = {},
  staleUpdate = false,
  release: typeof AGENT_RELEASE = AGENT_RELEASE,
) {
  const agentCalls: string[] = [];
  let installed = false;
  return Object.assign(
    inMemoryModels({
      agent: (_provider, operation, approved) => {
        agentCalls.push(approved === undefined ? operation : `${operation}:${approved.version}`);
        if (operation === "install" && approved?.sha256 === release.sha256) installed = true;
        if (staleUpdate)
          return Promise.resolve(
            operation === "install"
              ? {
                  ok: true,
                  state: "installed",
                  version: "1.0.0",
                  disclosure: release,
                  reason: "The published release changed since you were shown it; review it again",
                }
              : {
                  ok: true,
                  state: "installed",
                  version: "1.0.0",
                  ...(operation === "disclose" ? { disclosure: release } : {}),
                },
          );
        return Promise.resolve(
          installed
            ? { ok: true, state: "installed", version: release.version }
            : {
                ok: true,
                state: "missing",
                ...(operation === "disclose" ? { disclosure: release } : {}),
              },
        );
      },
      models: [GROQ_LARGE, GROQ_SMALL, ALPHA_ONE],
      providers: [
        provider("groq", "Groq", "api-key", [account("groq", "groq-large")], {
          models: [
            { id: "groq-large", name: "Groq Large" },
            { id: "groq-small", name: "Groq Small" },
          ],
        }),
        provider("alpha", "Alpha", "api-key", [account("alpha", "alpha-one")]),
        provider("beta", "Beta", "api-key"),
        provider("custom", "Custom endpoint", "api-key", [], {
          requires: ["route.url", "route.confirm"],
          secretOptional: true,
        }),
        provider("copilot", "Copilot subscription", "device-code"),
        provider("claude", "Claude subscription", "oauth", [], {
          models: [
            { id: "claude-a", name: "Claude A" },
            { id: "claude-b", name: "Claude B" },
          ],
        }),
        provider("nokey", "Local server", "keyless", [], { secretOptional: true }),
        provider("closed", "Closed host", "api-key", [], { refusal: "not routable yet" }),
        provider("agent-host", "Agent host", "agent"),
      ],
      current: GROQ_LARGE.key,
      refuse,
    }),
    { agentCalls },
  );
}

type Values = Record<string, Record<string, unknown>>;

/** The feature and the status line over `source`; the status line shows the model alone. */
export async function mountModels(
  source: ModelsSource,
  settings: Values = {},
  size: { readonly columns?: number; readonly rows?: number } = {},
) {
  const bound: [ModelRole, RoleBinding][] = [];
  const saved: (readonly string[])[] = [];
  const tiers: [string, string][] = [];
  const modelTierWrites: [string, string | undefined][] = [];
  const windowWrites: [string, number | undefined][] = [];
  const sourceWrites: (readonly string[])[] = [];
  const effortWrites: string[] = [];
  // The catalog hint takes list rows; the tests of other pickers read the list, so it starts hidden.
  const values: Values = {
    statusline: { left: "model", right: "" },
    ...settings,
    models: { catalogHintDismissed: true, pickerWidth: 120, pickerRows: 28, ...settings["models"] },
  };
  /** What the settings hold now; saving a preset or a tier changes it as the real store does. */
  const applied = (table: string, key: string, value: unknown): void =>
    mounted.config.set(configWith({ ...values, [table]: { ...values[table], [key]: value } }));
  const mounted = await mountFeature(
    modelsFeature({
      source,
      bindRole: (role, binding) => {
        bound.push([role, binding]);
        return { ok: true };
      },
      saveRecent: (keys) => saved.push(keys),
      savePresets: (presets) => {
        values["model"] = { ...values["model"], presets };
        applied("model", "presets", presets);
        return { ok: true };
      },
      setTier: (control, value) => {
        const [table = "", key = ""] = control.setting.id.split(".");
        tiers.push([control.setting.id, value]);
        values[table] = { ...values[table], [key]: value };
        applied(table, key, value);
        return { ok: true };
      },
      setModelTier: (model, tier) => {
        const { [model]: _old, ...rest } = (values["models"]?.["modelTiers"] ?? {}) as Record<
          string,
          string
        >;
        const next = tier === undefined ? rest : { ...rest, [model]: tier };
        modelTierWrites.push([model, tier]);
        values["models"] = { ...values["models"], modelTiers: next };
        applied("models", "modelTiers", next);
        return { ok: true };
      },
      setSources: (sources) => {
        sourceWrites.push(sources);
        applied("models", "sources", sources.join(","));
        return { ok: true };
      },
      setEffortDefault: (value) => {
        effortWrites.push(value);
        applied("effort", "default", value);
        return { ok: true };
      },
      dismissCatalogHint: () => {
        applied("models", "catalogHintDismissed", true);
        return { ok: true };
      },
      setContextWindow: (model, tokens) => {
        const { [model]: _old, ...rest } = (values["models"]?.["contextWindows"] ?? {}) as Record<
          string,
          number
        >;
        const next = tokens === undefined ? rest : { ...rest, [model]: tokens };
        windowWrites.push([model, tokens]);
        values["models"] = { ...values["models"], contextWindows: next };
        applied("models", "contextWindows", next);
        return { ok: true };
      },
    }),
    ["statusline", "palette"],
    {
      settings: values,
      // The picker keeps a margin and scrolls inside the window: room for the whole list.
      rows: 50,
      ...size,
    },
  );
  statusline.install(mounted);
  unmounts.push(() => mounted.view.unmount());
  await mounted.settle();
  const keys = async (text: string): Promise<void> => {
    await mounted.view.user.keyboard(text);
    await mounted.settle();
  };
  const press = async (name: RegExp): Promise<void> => {
    await mounted.view.user.press(mounted.view.getByRole("button", { name }));
    await mounted.settle();
  };
  const frame = (): string => mounted.view.frame();
  return {
    ...mounted,
    keys,
    press,
    frame,
    bound,
    saved,
    tiers,
    modelTierWrites,
    windowWrites,
    sourceWrites,
    effortWrites,
  };
}
