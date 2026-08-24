import {
  createElement,
  type UIActionBinding,
  type UIElement,
  type UIKey,
  type UILayoutStyle,
  type UIPointerRoute,
} from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import { fraction } from "./component-helpers.ts";

export const MAX_COMPONENT_ID_LENGTH = 128;

/**
 * Interaction phases that can carry a collection item identity.
 *
 * The scene contract requires action IDs to be unique across the whole
 * scene.  Collection item IDs, on the other hand, are intentionally local to
 * a component instance, so callers must not use the domain key as the wire
 * action identity.
 */
export type CollectionActionPhase = "select" | "toggle" | "expand" | "collapse" | "sort";

export function activeTabIndex(
  items: readonly {
    readonly id: UIKey;
    readonly disabled?: boolean;
    readonly selected?: boolean;
  }[],
  activeId: UIKey | undefined,
  controllerIndex?: number,
): number {
  if (items.length === 0) return -1;
  if (
    controllerIndex !== undefined &&
    controllerIndex >= 0 &&
    controllerIndex < items.length &&
    items[controllerIndex]?.disabled !== true
  ) {
    return controllerIndex;
  }
  if (activeId !== undefined) {
    const requested = items.findIndex((item) => sameKey(item.id, activeId));
    if (requested >= 0 && items[requested]?.disabled !== true) return requested;
  }
  const selected = items.findIndex((item) => item.selected === true && item.disabled !== true);
  if (selected >= 0) return selected;
  return items.findIndex((item) => item.disabled !== true);
}

export function sameKey(left: UIKey, right: UIKey): boolean {
  return String(left) === String(right);
}

/**
 * Build an application-owned node ID without promoting an item key to the
 * scene-global namespace. Components with an explicit root ID get readable,
 * stable descendants; unlabelled roots use renderer path/key identity.
 */
export function scopedNodeId(
  ownerId: UIKey | undefined,
  collection: string,
  itemId: UIKey | undefined,
  index: number,
): UIKey | undefined {
  if (ownerId === undefined) return undefined;
  const prefix = `${String(ownerId)}:${collection}:`;
  const identity =
    itemId === undefined ? `index-${String(index)}` : `key-${canonicalItemKey(itemId)}`;
  const source = `${prefix}${identity}`;
  return boundedComponentId(source);
}

/**
 * Build an action identity for a collection item without changing its domain
 * key.  The node identity is included in the source before scene projection,
 * which keeps two instances with the same item keys independently dispatchable
 * after the renderer canonicalizes both IDs.
 */
export function collectionActionId(
  ownerId: UIKey | undefined,
  collection: string,
  itemId: UIKey | undefined,
  index: number,
  phase: CollectionActionPhase = "select",
): UIKey {
  const nodeId = scopedNodeId(ownerId, collection, itemId, index);
  return collectionActionIdForNode(nodeId, collection, itemId, index, phase);
}

/** Build the same action identity when the renderer's canonical node ID is known. */
export function collectionActionIdForNode(
  nodeId: UIKey | undefined,
  collection: string,
  itemId: UIKey | undefined,
  index: number,
  phase: CollectionActionPhase = "select",
): string {
  const nodeIdentity = nodeId === undefined ? "unowned" : canonicalIdentifier(String(nodeId));
  const itemIdentity =
    itemId === undefined
      ? `index-${boundedCollectionIndex(index)}`
      : canonicalIdentifier(String(itemId));
  return boundedComponentId(`sytui-action:${collection}:${nodeIdentity}:${itemIdentity}:${phase}`);
}

function boundedCollectionIndex(index: number): number {
  if (!Number.isSafeInteger(index) || index < 0) return 0;
  return Math.min(index, 65_535);
}

/** Keep the first occurrence keyed; repeated or unkeyed entries use position. */
export function collectionItemKeys(
  itemIds: readonly (UIKey | undefined)[],
): readonly (UIKey | undefined)[] {
  const seen = new Set<string>();
  return itemIds.map((itemId) => {
    if (itemId === undefined) return undefined;
    const key = canonicalItemKey(itemId);
    if (seen.has(key)) return undefined;
    seen.add(key);
    return itemId;
  });
}

export function activeCollectionLabel(
  rows: readonly { readonly id: UIKey; readonly label?: string }[],
  activeIndex: number,
): string | undefined {
  if (activeIndex < 0) return undefined;
  const row = rows[activeIndex];
  return row?.label ?? (row === undefined ? undefined : String(row.id));
}

/** Keep relationship/node IDs within the spec bound without losing determinism. */
export function boundedComponentId(value: string): string {
  if (value.length <= MAX_COMPONENT_ID_LENGTH) return value;
  const suffix = `:${stableIdentity(value)}`;
  return `${value.slice(0, MAX_COMPONENT_ID_LENGTH - suffix.length)}${suffix}`;
}

/** Stable keys let the JSX projector derive a path-scoped ID for unlabelled roots. */
export function scopedNodeKey(
  collection: string,
  itemId: UIKey | undefined,
  index: number,
): string {
  const identity = itemId === undefined ? String(index) : canonicalItemKey(itemId);
  return boundedComponentId(`sytui:${collection}:${identity}:${stableIdentity(identity)}`);
}

/** Apply the same collection identity policy to an already-built primitive. */
export function scopedElement(
  element: UIElement,
  ownerId: UIKey | undefined,
  collection: string,
  itemId: UIKey | undefined,
  index: number,
): UIElement {
  const id = scopedNodeId(ownerId, collection, itemId, index);
  return createElement(
    element.kind,
    id === undefined ? element.props : { ...element.props, id },
    element.children,
    id === undefined ? scopedNodeKey(collection, itemId, index) : null,
  );
}

/** Create a collection child with an owner-scoped ID or a path-scoped key. */
export function scopedView(
  props: Readonly<object>,
  ownerId: UIKey | undefined,
  collection: string,
  itemId: UIKey | undefined,
  index: number,
): UIElement {
  return scopedElement(createElement("view", props), ownerId, collection, itemId, index);
}

function canonicalItemKey(itemId: UIKey): string {
  return String(itemId);
}

function canonicalIdentifier(value: string): string {
  if (DECIMAL_IDENTIFIER.test(value)) return String(BigInt(value));
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & UINT64_MAX;
  }
  return String(hash === 0n || hash === 1n ? 2n : hash);
}

const UINT64_MAX = 18_446_744_073_709_551_615n;
const DECIMAL_IDENTIFIER = /^(?:0|[1-9][0-9]*)$/u;

export function cellLayout(columnCount: number): UILayoutStyle {
  return {
    width: fraction(columnCount > 0 ? 1 : 1),
    overflow: "clip",
  };
}

export function tableCell(value: string | number | bigint | undefined): string {
  return value === undefined ? "" : String(value);
}

export function actionBindings(
  commandId: string,
  title: string,
  disabled: boolean,
  keys: readonly string[],
  actionId?: UIKey,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId,
      title,
      disabled,
      keyboardRoutes: Object.freeze(
        keys.map((key) => Object.freeze({ keys: Object.freeze([key]) })),
      ),
      pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
    }),
  ]);
}

/** Append missing pointer routes without rebuilding authored action IDs. */
export function appendPointerRoutes(
  bindings: readonly UIActionBinding[] | undefined,
  routes: readonly UIPointerRoute[],
): readonly UIActionBinding[] | undefined {
  if (bindings === undefined || routes.length === 0) return bindings;
  return Object.freeze(
    bindings.map((binding) => {
      const pointerRoutes = [...(binding.pointerRoutes ?? [])];
      const seen = new Set<string>(pointerRoutes.map(pointerRouteKey));
      for (const route of routes) {
        const key = pointerRouteKey(route);
        if (seen.has(key)) continue;
        seen.add(key);
        pointerRoutes.push(Object.freeze({ ...route }));
      }
      return Object.freeze({ ...binding, pointerRoutes: Object.freeze(pointerRoutes) });
    }),
  );
}

export function selectionNavigationBindings(
  label: string,
  disabled: boolean,
  actionId?: UIKey,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId: "selection.previous",
      title: `previous ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowUp"]) }),
        Object.freeze({ keys: Object.freeze(["k"]) }),
      ]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId: "selection.next",
      title: `next ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowDown"]) }),
        Object.freeze({ keys: Object.freeze(["j"]) }),
      ]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId: "selection.first",
      title: `first ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["Home"]) })]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId: "selection.last",
      title: `last ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["End"]) })]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId: "selection.scroll",
      title: `scroll ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([]),
      pointerRoutes: Object.freeze([Object.freeze({ gesture: "scroll" as const, button: null })]),
    }),
  ]);
}

export function editorBindings(
  saveCommandId: string,
  cancelCommandId: string,
  disabled: boolean,
  focusKey = "Enter",
): readonly UIActionBinding[] {
  const focusBinding = appendPointerRoutes(
    actionBindings("editor.focus", "focus editor", disabled, [focusKey]),
    [{ gesture: "drag", button: "primary" }],
  );
  return Object.freeze([
    ...(focusBinding ?? []),
    ...actionBindings(saveCommandId, "save editor", disabled, ["Control+S"]),
    ...actionBindings(cancelCommandId, "cancel editor", disabled, ["Escape"]),
  ]);
}

function pointerRouteKey(route: UIPointerRoute): string {
  const button =
    route.button === undefined ? "default" : route.button === null ? "any" : route.button;
  return `${route.gesture}:${button}`;
}

function stableIdentity(value: string): string {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619) >>> 0;
  }
  return hash.toString(36);
}

export function dismissBindings(commandId: string, title: string): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
      pointerRoutes: Object.freeze([
        Object.freeze({ gesture: "context" as const, button: "secondary" as const }),
      ]),
    }),
  ]);
}

export function cleanProps(
  props: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}
