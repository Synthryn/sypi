import type { UsageSnapshot, UsageSnapshotItem } from "../../../core/usage-snapshot.ts";
import { Container, SettingsList } from "@synthryn/sypi-tui";
import { getSettingsListTheme } from "../theme/theme.ts";

export interface SettingsUsageSource {
  read(options?: { readonly refresh?: boolean }): Promise<UsageSnapshot>;
}

export interface SettingsUsageOptions {
  readonly source: SettingsUsageSource;
  readonly close: () => void;
  readonly isProviderConfigured?: (providerId: string) => boolean;
}

function percentage(value: number): string {
  return `${Math.round(value)}%`;
}

function itemValue(item: UsageSnapshotItem): string {
  if (item.expired) return "refilled";
  if (item.kind === "window") return percentage(item.utilization);
  if (item.remaining !== undefined)
    return item.limit === undefined
      ? `${item.remaining} left`
      : `${item.remaining}/${item.limit} left`;
  return item.status ?? "not reported";
}

function itemDetail(item: UsageSnapshotItem): string {
  const state = item.expired
    ? "refilled; refresh before relying on this reading"
    : item.stale
      ? "reading is stale; refresh before relying on it"
      : "current cached reading";
  if (item.kind === "window") return state;
  return item.status === undefined ? state : `${state}; provider status: ${item.status}`;
}

/**
 * Settings-owned subscription usage view. Cached data appears first; refresh is
 * explicit because it can query configured provider credentials.
 */
export class SettingsUsageComponent extends Container {
  readonly #source: SettingsUsageSource;
  readonly #close: () => void;
  readonly #isProviderConfigured: (providerId: string) => boolean;
  #snapshot: UsageSnapshot | undefined;
  #list: SettingsList | undefined;
  #status = "reading cached usage";
  #closed = false;
  #refreshing = false;

  constructor(options: SettingsUsageOptions) {
    super();
    this.#source = options.source;
    this.#close = options.close;
    this.#isProviderConfigured = options.isProviderConfigured ?? (() => true);
    this.rebuild();
    void this.load();
  }

  handleInput(data: string): void {
    this.#list?.handleInput(data);
  }

  private rebuild(): void {
    this.clear();
    const providers = this.visibleProviders();
    const items =
      this.#snapshot === undefined
        ? [
            {
              id: "refresh",
              label: "usage",
              description: this.#status,
              currentValue: this.#refreshing ? "refreshing" : "loading",
              values: ["refresh"],
            },
          ]
        : [
            {
              id: "refresh",
              label: "refresh usage",
              description: this.#status,
              currentValue: this.#refreshing ? "refreshing" : "press enter",
              values: ["refresh"],
            },
            ...providers.flatMap((provider) =>
              provider.items.map((item, index) => ({
                id: `usage:${provider.id}:${index}`,
                label: `${provider.label} · ${item.name}`,
                description: itemDetail(item),
                currentValue: itemValue(item),
                values: ["inspect"],
              })),
            ),
          ];
    this.#list = new SettingsList(
      items,
      10,
      getSettingsListTheme(),
      (id) => this.activate(id),
      () => this.close(),
      {
        enableSearch: true,
      },
    );
    this.addChild(this.#list);
  }

  private activate(id: string): void {
    if (id === "refresh") {
      void this.load(true);
      return;
    }
    const match = /^usage:([^:]+):(\d+)$/u.exec(id);
    if (match === null || this.#snapshot === undefined) return;
    const provider = this.visibleProviders().find((candidate) => candidate.id === match[1]);
    const index = Number(match[2]);
    const selected = provider?.items[index];
    if (selected === undefined) return;
    this.#status = itemDetail(selected);
    this.rebuild();
  }

  private async load(refresh = false): Promise<void> {
    if (this.#refreshing) return;
    this.#refreshing = true;
    this.#status = refresh ? "refreshing configured provider usage" : "reading cached usage";
    this.rebuild();
    try {
      this.#snapshot = await this.#source.read(refresh ? { refresh: true } : undefined);
      const visibleProviders = this.visibleProviders();
      this.#status =
        visibleProviders.length === 0
          ? this.#snapshot.providers.length === 0
            ? "no usage recorded yet; sign in to a subscription provider and run a turn"
            : "no configured provider usage; run /login for a subscription provider"
          : refresh
            ? "usage refreshed"
            : "cached usage";
    } catch (error) {
      this.#status = `usage refresh failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.#refreshing = false;
      if (!this.#closed) this.rebuild();
    }
  }

  private close(): void {
    this.#closed = true;
    this.#close();
  }

  private visibleProviders(): readonly UsageSnapshot["providers"][number][] {
    return (
      this.#snapshot?.providers.filter((provider) => this.#isProviderConfigured(provider.id)) ?? []
    );
  }
}
