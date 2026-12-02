import type {
  ContributionDelivery,
  ContributionRecord,
} from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PluginSlotSelection } from "../../../../packages/protocol/src/plugin-customization-contract.ts";
import type {
  PublicParams,
  PublicView,
  PublicViewBinding,
} from "../../../../packages/protocol/src/public-session-methods.ts";
import type { ControlResult } from "./control.ts";

/** One thing a package published for the session, with the handles that make its controls live. */
export interface ViewDelivery {
  readonly deliveryId: string;
  readonly delivery: ContributionDelivery;
  /** Absent for a notification, which has no controls. */
  readonly binding: PublicViewBinding | undefined;
}

/** What installed packages publish: views, notices, layouts and the commands they offer. */
export interface PluginViews {
  records(): readonly ContributionRecord[];
  deliveries(): readonly ViewDelivery[];
  /** The sidebar and region choices the active profile made. */
  layout(): readonly PluginSlotSelection[];
  /**
   * Moves when the snapshot of a newly opened session lands, so everything published before it is
   * what the session already held; later changes are new.
   */
  epoch(): number;
  /** Calls `listener` whenever the registry or a published view changes. */
  subscribe(listener: () => void): () => void;
  /** Sends one control's value to its package; the runtime refuses a stale or used handle. */
  action(request: Omit<PublicParams<"client.view.action">, "attachmentId">): Promise<ControlResult>;
  /** Runs a package command with `text` as its argument. */
  run(packageId: string, name: string, text: string | undefined): Promise<ControlResult>;
}

export const NO_RECORDS: readonly ContributionRecord[] = [];

export const noPluginViews: PluginViews = {
  epoch: () => 0,
  records: () => NO_RECORDS,
  deliveries: () => [],
  layout: () => [],
  subscribe: () => () => undefined,
  action: () => Promise.resolve({ ok: false, reason: "this runtime has no plugin views" }),
  run: () => Promise.resolve({ ok: false, reason: "this runtime has no plugin commands" }),
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The binding the runtime issued for exactly this view, or `undefined`. */
export function bindingOf(
  view: PublicView,
  bindings: readonly PublicViewBinding[],
): PublicViewBinding | undefined {
  return bindings.find(
    (binding) =>
      same(binding.scope, view.scope) &&
      same(binding.target, view.target) &&
      same(binding.execution, view.execution),
  );
}
