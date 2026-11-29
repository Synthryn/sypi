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
  /** Presses the button `nodeId`, first sending the fields (one line or many) typed into and not yet sent. */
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

/** The text fields of a view by node id, each with what the package published in it. */
function publishedInputs(
  node: PublicClientNode,
  into = new Map<string, string>(),
): Map<string, string> {
  if (node.kind === "group") for (const child of node.children) publishedInputs(child, into);
  else if (node.kind === "input") into.set(node.nodeId, node.value);
  return into;
}

/** The text fields of a view whose typed text differs from what the package published. */
function editedFields(
  root: PublicClientNode,
  deliveryId: string,
  state: ViewsState,
): readonly { readonly nodeId: string; readonly text: string }[] {
  return [...publishedInputs(root)].flatMap(([nodeId, published]) => {
    const text = state.fields[`${deliveryId}/${nodeId}`];
    return text !== undefined && text !== published ? [{ nodeId, text }] : [];
  });
}

/** How long a button waits for the package's new view after sending it a field; most answer at once. */
const REPLACEMENT_WAIT_MS = 400;

/** Resolves once a change `subscribe` reports leaves `done` true, or after the wait when none does. */
async function changedUntil(
  subscribe: (listener: () => void) => () => void,
  done: () => boolean,
): Promise<void> {
  const stops: (() => void)[] = [];
  await new Promise<void>((resolve) => {
    stops.push(
      subscribe(() => {
        if (done()) resolve();
      }),
    );
    const timer = setTimeout(resolve, REPLACEMENT_WAIT_MS);
    stops.push(() => clearTimeout(timer));
  });
  for (const stop of stops) stop();
}

/** The view a delivery draws; a notice is its own view. */
const viewOf = ({ deliveryId, delivery }: ViewDelivery): string =>
  delivery.kind === "notification"
    ? deliveryId
    : `${delivery.view.scope.pluginId}/${delivery.view.scope.viewId}`;

/** The newest delivery of `view`: a package publishing again gives its view another delivery. */
const newestOf = (all: readonly ViewDelivery[], view: ViewDelivery): ViewDelivery | undefined =>
  all.findLast((d) => viewOf(d) === viewOf(view));

/** What identifies one drawn view: a replacement has another revision, so everything of it resets. */
const identityOf = (delivery: ViewDelivery): string =>
  delivery.delivery.kind === "notification"
    ? delivery.deliveryId
    : `${delivery.deliveryId}/${delivery.delivery.view.scope.viewRevision}`;

/** Text typed into the fields of a view that its package published again, where the field is as it was. */
function carriedFields(
  before: ViewsState,
  deliveries: readonly ViewDelivery[],
): Record<string, string> {
  const carried: Record<string, string> = {};
  const known = new Set(before.deliveries.map(identityOf));
  for (const old of before.deliveries) {
    const next = newestOf(deliveries, old);
    if (
      old.delivery.kind === "notification" ||
      next?.delivery.kind === undefined ||
      next.delivery.kind === "notification" ||
      known.has(identityOf(next))
    )
      continue;
    const published = publishedInputs(next.delivery.view.root);
    for (const [nodeId, was] of publishedInputs(old.delivery.view.root)) {
      const text = before.fields[`${old.deliveryId}/${nodeId}`];
      const handle = old.binding?.actions.find((a) => a.nodeId === nodeId)?.handle;
      // Text already sent is not waiting for a button: the package published what it made of it.
      const unsent =
        handle !== undefined && handle !== null && !before.used.includes(handle.actionId);
      if (text !== undefined && unsent && published.get(nodeId) === was)
        carried[`${next.deliveryId}/${nodeId}`] = text;
    }
  }
  return carried;
}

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
      // A replaced view is a new view: its fields start from what the package published, except
      // those it published unchanged, which keep the text typed into them.
      fields: {
        ...Object.fromEntries(
          Object.entries(before.fields).filter(([key]) =>
            before.deliveries.some(
              (d) => key.startsWith(`${d.deliveryId}/`) && survivesDelivery(identityOf(d)),
            ),
          ),
        ),
        ...carriedFields(before, deliveries),
      },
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
      const shown = state.get().deliveries.find((d) => d.deliveryId === deliveryId);
      if (shown === undefined || shown.delivery.kind === "notification")
        return this.dispatch(deliveryId, nodeId, { kind: "press" });
      // A field is only sent by its own key; a button beside it must still see what was typed.
      // The edits are read once, before anything is sent: a package that answers each field with a
      // new view (new delivery, new handles, typed text reset) cannot take the rest away.
      const newest = (): ViewDelivery | undefined => newestOf(state.get().deliveries, shown);
      for (const edit of editedFields(shown.delivery.view.root, deliveryId, state.get())) {
        const now = newest();
        const live = now?.binding?.actions.find((a) => a.nodeId === edit.nodeId)?.handle;
        if (now === undefined || !live || state.get().used.includes(live.actionId)) continue;
        const sentFrom = identityOf(now);
        const replaced = changedUntil(
          (listener) => views.subscribe(listener),
          () => {
            const next = newest();
            return next !== undefined && identityOf(next) !== sentFrom;
          },
        );
        if (!(await this.dispatch(now.deliveryId, edit.nodeId, { kind: "input", text: edit.text })))
          return false;
        await replaced;
      }
      return this.dispatch(newest()?.deliveryId ?? deliveryId, nodeId, { kind: "press" });
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}
