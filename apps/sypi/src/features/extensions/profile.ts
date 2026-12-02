import type {
  PluginSelector,
  PluginSlotSelection,
} from "../../../../../packages/protocol/src/plugin-customization-contract.ts";
import { MAX_SELECTED_PLUGIN_TOOLS } from "../../../../../packages/runtime/src/profiles/plugin-tool-selection.ts";
import type { ExtensionOpsConfig } from "../../config/domains/extension-ops.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { PluginOrderEntry, PluginProfileSource } from "../../runtime/plugin-profile.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { changeLayout, type LayoutAction } from "../plugin-views/layout.ts";
import { fill } from "../../text/template.ts";

export interface PluginProfileState {
  /** The order being edited: what the draft resolves to, then the person's moves. */
  readonly working: readonly PluginOrderEntry[] | undefined;
  readonly conflicts: readonly string[];
  readonly layout: readonly PluginSlotSelection[];
  /** The plugin tools the draft offers the model. */
  readonly tools: readonly PluginSelector[];
  readonly loaded: boolean;
  /** The runtime is still starting; the read is repeated until it answers. */
  readonly pending: boolean;
  readonly dirty: boolean;
  readonly message: string | undefined;
  readonly error: string | undefined;
}

export interface PluginProfile {
  readonly state: Store<PluginProfileState>;
  readonly load: () => Promise<void>;
  /** Move the package at `index` of the working order one place `by` (-1 earlier, 1 later). */
  readonly move: (index: number, by: -1 | 1) => void;
  /** Put the working order into the profile draft and read back what it resolves to. */
  readonly applyOrder: () => Promise<void>;
  /** One layout control on one registered layout; a retired registration is refused. */
  readonly place: (
    selector: PluginSlotSelection["contents"][number],
    action: LayoutAction,
  ) => Promise<void>;
  /** Offer a plugin tool to the model, or stop offering it; each call still asks for consent. */
  readonly toggleTool: (selector: PluginSelector, on: boolean) => Promise<void>;
  /** Publish the profile draft. */
  readonly save: () => Promise<void>;
}

/**
 * The plugin order and layout controls of the profile: every edit goes into the profile's draft,
 * which survives closing the manager, and nothing applies until it is saved.
 */
export function createPluginProfile(
  source: PluginProfileSource,
  views: PluginViews,
  ops: () => ExtensionOpsConfig,
): PluginProfile {
  const state = createStore<PluginProfileState>({
    working: undefined,
    conflicts: [],
    layout: [],
    tools: [],
    loaded: false,
    pending: false,
    dirty: false,
    message: undefined,
    error: undefined,
  });
  const patch = (next: Partial<PluginProfileState>): void => state.set((s) => ({ ...s, ...next }));
  return {
    state,
    async load() {
      const [order, layout, tools] = await Promise.all([
        source.order(),
        source.layout(),
        source.tools(),
      ]);
      if (!order.ok) {
        return order.pending === true
          ? patch({ pending: true, error: undefined })
          : patch({ error: order.reason, loaded: true, pending: false });
      }
      patch({
        working: order.order,
        conflicts: order.conflicts,
        layout: layout.ok ? layout.layout : [],
        tools: tools.ok ? tools.tools : [],
        loaded: true,
        pending: false,
        dirty: source.dirty(),
        error: layout.ok ? undefined : layout.reason,
      });
    },
    move(index, by) {
      const { working } = state.get();
      const other = index + by;
      const [a, b] = [working?.[index], working?.[other]];
      if (working === undefined || a === undefined || b === undefined) return;
      const next = [...working];
      next[index] = b;
      next[other] = a;
      patch({ working: next, message: undefined });
    },
    async applyOrder() {
      const { working } = state.get();
      if (working === undefined) return;
      const result = await source.setOrder(working);
      if (!result.ok) return patch({ error: result.reason });
      patch({
        working: result.order,
        conflicts: result.conflicts,
        dirty: source.dirty(),
        message: ops().orderApplied,
        error: undefined,
      });
    },
    async place(selector, action) {
      const registered = views
        .records()
        .some(
          (record) =>
            record.state === "eligible" &&
            record.descriptor.kind === "layout" &&
            record.key.origin === selector.origin &&
            record.key.packageId === selector.packageId &&
            record.key.contributionId === selector.contributionId,
        );
      // A registration of an earlier generation is not a layout anymore; the draft stays as it is.
      if (!registered) return patch({ error: ops().layoutRetired });
      let next: readonly PluginSlotSelection[];
      try {
        next = changeLayout(state.get().layout, selector, action);
      } catch (error) {
        return patch({ error: error instanceof Error ? error.message : String(error) });
      }
      const result = await source.setLayout(next);
      if (!result.ok) return patch({ error: result.reason });
      patch({ layout: result.layout, dirty: source.dirty(), message: undefined, error: undefined });
    },
    async toggleTool(selector, on) {
      const others = state
        .get()
        .tools.filter(
          (item) =>
            item.origin !== selector.origin ||
            item.packageId !== selector.packageId ||
            item.contributionId !== selector.contributionId,
        );
      const next = on ? [...others, selector] : others;
      if (next.length > MAX_SELECTED_PLUGIN_TOOLS)
        return patch({ error: fill(ops().toolsFull, { limit: MAX_SELECTED_PLUGIN_TOOLS }) });
      const result = await source.setTools(next);
      if (!result.ok) return patch({ error: result.reason });
      patch({ tools: result.tools, dirty: source.dirty(), message: undefined, error: undefined });
    },
    async save() {
      const result = await source.save();
      if (!result.ok) return patch({ error: result.reason });
      patch({ dirty: source.dirty(), message: ops().orderSaved, error: undefined });
    },
  };
}

export const orderLabel = (entry: PluginOrderEntry): string => `${entry.origin}/${entry.packageId}`;
