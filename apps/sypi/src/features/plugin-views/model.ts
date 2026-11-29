import {
  matchPublicAction,
  type PublicActionValue,
  type PublicClientNode,
  type PublicParams,
} from "../../../../../packages/protocol/src/public-session-contract.ts";
import type { PluginViewsConfig } from "../../config/domains/plugin-views.ts";
import type { PluginViews, ViewDelivery } from "../../runtime/plugin-views.ts";
import { createStore, type Store } from "../../state/store.ts";
import type { PendingFocus } from "./refocus.ts";
import { panelDeliveries } from "./status.ts";

export interface ViewsState {
  readonly deliveries: readonly ViewDelivery[];
  /** Text typed in a field, by `<deliveryId>/<nodeId>`; dropped with the view it was typed in. */
  readonly fields: Readonly<Record<string, string>>;
  /** Handles already sent: each is good once, until a replacement view brings new ones. */
  readonly used: readonly string[];
  /** What happened to the last action of a delivery. */
  readonly status: Readonly<Record<string, string>>;
}

export interface PluginViewsModel {
  readonly state: Store<ViewsState>;
  readonly setField: (deliveryId: string, nodeId: string, text: string) => void;
  /** Send `value` for the control `nodeId` of the view shown as `deliveryId`; refused when stale. */
  readonly dispatch: (
    deliveryId: string,
    nodeId: string,
    value: PublicActionValue,
  ) => Promise<boolean>;
  /** Presses the button `nodeId`, first sending the multi-line fields typed into and not yet sent. */
  readonly press: (deliveryId: string, nodeId: string) => Promise<boolean>;
  /** Shows `text` under the view shown as `deliveryId`. */
  readonly say: (deliveryId: string, text: string) => void;
  /** Whether the view was already there when this run began: history, not live interface. */
  readonly isHistory: (delivery: ViewDelivery) => boolean;
  /** The control just pressed, until the panel's next view takes the keyboard back to it. */
  readonly pendingFocus: { current: PendingFocus | undefined };
  readonly dispose: () => void;
  /** The folder holding each package's own data folder, when known: where its pictures may live. */
  readonly dataRoot?: string;
}

/** The multi-line fields of a view whose typed text differs from what the package published. */
function editedAreas(
  root: PublicClientNode,
  deliveryId: string,
  state: ViewsState,
): readonly { readonly nodeId: string; readonly text: string }[] {
  const found: { nodeId: string; text: string }[] = [];
  const visit = (node: PublicClientNode): void => {
    if (node.kind === "group") node.children.forEach(visit);
    if (node.kind !== "input" || node.multiline !== true) return;
    const text = state.fields[`${deliveryId}/${node.nodeId}`];
    if (text !== undefined && text !== node.value) found.push({ nodeId: node.nodeId, text });
  };
  visit(root);
  return found;
}

/** How long a button waits for the package's new view after sending it a field; most answer at once. */
const REPLACEMENT_WAIT_MS = 400;

/** Resolves on the next change `subscribe` reports, or after the wait when none comes. */
async function nextChange(subscribe: (listener: () => void) => () => void): Promise<void> {
  const stops: (() => void)[] = [];
  const changed = new Promise<void>((resolve) => {
    stops.push(subscribe(() => resolve()));
  });
  const waited = new Promise<void>((resolve) => setTimeout(resolve, REPLACEMENT_WAIT_MS));
  await Promise.race([changed, waited]);
  for (const stop of stops) stop();
}

/** What identifies one drawn view: a replacement has another revision, so everything of it resets. */
const identityOf = (delivery: ViewDelivery): string =>
  delivery.delivery.kind === "notification"
    ? delivery.deliveryId
    : `${delivery.deliveryId}/${delivery.delivery.view.scope.viewRevision}`;

export function createPluginViews(
  views: PluginViews,
  config: () => PluginViewsConfig,
  dataRoot?: string,
): PluginViewsModel {
  const state = createStore<ViewsState>({
    deliveries: panelDeliveries(views),
    fields: {},
    used: [],
    status: {},
  });
  const earlierRun = new Set(state.get().deliveries.map(identityOf));
  let disposed = false;
  const patch = (next: Partial<ViewsState>): void => state.set((s) => ({ ...s, ...next }));
  const stop = views.subscribe(() => {
    const deliveries = panelDeliveries(views);
    const live = new Set(deliveries.map(identityOf));
    const before = state.get();
    const gone = new Set(
      before.deliveries.map(identityOf).filter((identity) => !live.has(identity)),
    );
    const survivesDelivery = (id: string): boolean => !gone.has(id);
    const handles = new Set(
      deliveries.flatMap(
        ({ binding }) =>
          binding?.actions.flatMap((a) => (a.handle === null ? [] : [a.handle.actionId])) ?? [],
      ),
    );
    state.set({
      deliveries,
      // A replaced view is a new view: its fields start from what the package published.
      fields: Object.fromEntries(
        Object.entries(before.fields).filter(([key]) =>
          before.deliveries.some(
            (d) => key.startsWith(`${d.deliveryId}/`) && survivesDelivery(identityOf(d)),
          ),
        ),
      ),
      used: before.used.filter((id) => handles.has(id)),
      status: Object.fromEntries(
        Object.entries(before.status).filter(([id]) =>
          deliveries.some((d) => d.deliveryId === id && live.has(identityOf(d))),
        ),
      ),
    });
  });
  const say = (deliveryId: string, text: string): void =>
    patch({ status: { ...state.get().status, [deliveryId]: text } });

  return {
    state,
    pendingFocus: { current: undefined },
    ...(dataRoot === undefined ? {} : { dataRoot }),
    say,
    isHistory: (delivery) => earlierRun.has(identityOf(delivery)),
    setField: (deliveryId, nodeId, text) =>
      patch({ fields: { ...state.get().fields, [`${deliveryId}/${nodeId}`]: text } }),
    async dispatch(deliveryId, nodeId, value) {
      const labels = config();
      const found = state.get().deliveries.find((d) => d.deliveryId === deliveryId);
      const { delivery, binding } = found ?? {};
      const handle = binding?.actions.find((action) => action.nodeId === nodeId)?.handle;
      if (
        disposed ||
        delivery === undefined ||
        delivery.kind === "notification" ||
        binding === undefined ||
        handle === undefined ||
        handle === null ||
        state.get().used.includes(handle.actionId)
      ) {
        say(deliveryId, labels.unavailableText);
        return false;
      }
      const request = {
        target: delivery.view.target,
        execution: delivery.view.execution,
        scope: delivery.view.scope,
        nodeId,
        ...handle,
        value,
      } satisfies Omit<PublicParams<"client.view.action">, "attachmentId">;
      try {
        // Correspondence only: the runtime still decides whether the handle is current.
        matchPublicAction({ attachmentId: "local", ...request }, "local", delivery.view, binding);
      } catch {
        say(deliveryId, labels.unavailableText);
        return false;
      }
      patch({ used: [...state.get().used, handle.actionId] });
      say(deliveryId, labels.sentText);
      const result = await views.action(request);
      if (!result.ok) say(deliveryId, labels.unknownText);
      return result.ok;
    },
    async press(deliveryId, nodeId) {
      const found = state.get().deliveries.find((d) => d.deliveryId === deliveryId)?.delivery;
      if (found !== undefined && found.kind !== "notification") {
        // A multi-line field is only sent by its own key; a button beside it must still see what was typed.
        for (const edit of editedAreas(found.view.root, deliveryId, state.get())) {
          const now = state.get();
          const live = now.deliveries
            .find((d) => d.deliveryId === deliveryId)
            ?.binding?.actions.find((a) => a.nodeId === edit.nodeId)?.handle;
          if (!live || now.used.includes(live.actionId)) continue;
          // The package answers a field with a new view whose buttons carry new handles: press those.
          const replaced = nextChange((listener) => views.subscribe(listener));
          if (!(await this.dispatch(deliveryId, edit.nodeId, { kind: "input", text: edit.text })))
            return false;
          await replaced;
        }
      }
      return this.dispatch(deliveryId, nodeId, { kind: "press" });
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}
