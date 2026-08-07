import { Container, SettingsList } from "@synthryn/sypi-tui";
import { getSettingsListTheme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";

/** A runtime model fact suitable for Settings presentation. */
export interface SettingsModelFact {
  readonly provider: string;
  readonly id: string;
  readonly label: string;
}

export interface SettingsModelsRefresh {
  readonly models: readonly SettingsModelFact[];
  readonly error?: string;
}

/** Narrow runtime seam: Settings can render cached facts without owning catalog state. */
export interface SettingsModelsSource {
  snapshot(): readonly SettingsModelFact[];
  refresh(options: { readonly signal: AbortSignal }): Promise<SettingsModelsRefresh>;
}

export interface SettingsModelsOptions {
  readonly source: SettingsModelsSource;
  readonly active?: { readonly provider: string; readonly id: string };
  select(model: SettingsModelFact): Promise<void>;
  close(): void;
}

function modelKey(model: Pick<SettingsModelFact, "provider" | "id">): string {
  return `${model.provider}/${model.id}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Settings-local model browser. It starts from a cached snapshot; network work
 * happens only after an explicit refresh, and cancellation never blocks input.
 */
export class SettingsModelsComponent extends Container {
  readonly #source: SettingsModelsSource;
  readonly #select: (model: SettingsModelFact) => Promise<void>;
  readonly #close: () => void;
  #models: readonly SettingsModelFact[];
  #active: { readonly provider: string; readonly id: string } | undefined;
  #list: SettingsList | undefined;
  #refreshAbort: AbortController | undefined;
  #closed = false;
  #status: string;

  constructor(options: SettingsModelsOptions) {
    super();
    this.#source = options.source;
    // oxlint-disable-next-line typescript/unbound-method -- the referenced method is a plain closure that never relies on `this`; callers already re-invoke it through an arrow or the owning object
    this.#select = options.select;
    // oxlint-disable-next-line typescript/unbound-method -- the referenced method is a plain closure that never relies on `this`; callers already re-invoke it through an arrow or the owning object
    this.#close = options.close;
    this.#active = options.active;
    this.#models = options.source.snapshot();
    this.#status =
      this.#models.length === 0
        ? "no cached models; refresh to check configured providers"
        : "cached model facts";
    this.rebuild();
  }

  handleInput(data: string): void {
    if (data === "r") {
      void this.refresh();
      return;
    }
    this.#list?.handleInput(data);
  }

  dispose(): void {
    this.#closed = true;
    this.#refreshAbort?.abort();
    this.#refreshAbort = undefined;
  }

  private rebuild(): void {
    this.clear();
    this.addChild(new DynamicBorder());
    const activeKey = this.#active === undefined ? undefined : modelKey(this.#active);
    const providerCounts = new Map<string, number>();
    for (const model of this.#models)
      providerCounts.set(model.provider, (providerCounts.get(model.provider) ?? 0) + 1);
    const items = [
      {
        id: "primary",
        label: "role · primary",
        description: "current session model. Select a discovered model below to change it.",
        currentValue: activeKey ?? "unset",
      },
      {
        id: "fallback",
        label: "role · fallback",
        description:
          "no separate scoped fallback is stored. Provider runtime decides compatible retry behavior.",
        currentValue: "runtime-managed",
      },
      ...Array.from(providerCounts, ([provider, count]) => ({
        id: `provider:${provider}`,
        label: `provider · ${provider}`,
        description: "readiness comes only from cached or refreshed runtime catalog facts.",
        currentValue: `${count} model${count === 1 ? "" : "s"}`,
      })),
      {
        id: "refresh",
        label: "refresh models",
        description: this.#status,
        currentValue: this.#refreshAbort === undefined ? "press enter or r" : "refreshing",
        values: ["refresh"],
      },
      ...this.#models.map((model) => ({
        id: `model:${modelKey(model)}`,
        label: model.label,
        description: `provider ${model.provider}; select as current session model.`,
        currentValue: modelKey(model) === activeKey ? "active" : "select",
        values: ["select"],
      })),
    ];
    this.#list = new SettingsList(
      items,
      10,
      getSettingsListTheme(),
      (id) => this.activate(id),
      () => this.cancel(),
      { enableSearch: true },
    );
    this.addChild(this.#list);
    this.addChild(new DynamicBorder());
  }

  private activate(id: string): void {
    if (id === "refresh") {
      void this.refresh();
      return;
    }
    if (!id.startsWith("model:")) return;
    const selected = this.#models.find((model) => `model:${modelKey(model)}` === id);
    if (selected !== undefined) void this.selectModel(selected);
  }

  private async refresh(): Promise<void> {
    if (this.#refreshAbort !== undefined) return;
    const abort = new AbortController();
    this.#refreshAbort = abort;
    this.#status = "refreshing configured provider catalogs";
    this.rebuild();
    try {
      const result = await this.#source.refresh({ signal: abort.signal });
      if (this.#closed || this.#refreshAbort !== abort) return;
      this.#models = result.models;
      this.#status =
        result.error === undefined
          ? "catalog refreshed"
          : `refresh failed: ${result.error}; cached models retained`;
    } catch (error) {
      if (this.#closed || this.#refreshAbort !== abort) return;
      this.#status = abort.signal.aborted
        ? "refresh cancelled; cached models retained"
        : `refresh failed: ${errorMessage(error)}; cached models retained`;
    } finally {
      if (this.#refreshAbort === abort) {
        this.#refreshAbort = undefined;
        if (!this.#closed) this.rebuild();
      }
    }
  }

  private async selectModel(model: SettingsModelFact): Promise<void> {
    this.#status = `selecting ${model.label}`;
    this.rebuild();
    try {
      await this.#select(model);
      if (this.#closed) return;
      this.#active = { provider: model.provider, id: model.id };
      this.#status = `selected ${model.label}`;
    } catch (error) {
      if (this.#closed) return;
      this.#status = `model selection failed: ${errorMessage(error)}`;
    }
    if (!this.#closed) this.rebuild();
  }

  private cancel(): void {
    this.dispose();
    this.#close();
  }
}
