import { useEffect, useRef, type RefCallback } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import type { PublicView } from "../../../../../packages/protocol/src/public-session-methods.ts";
import type { PluginViewsModel } from "./model.ts";
import { REFOCUS_WINDOW_MS, buttonIds, freshTarget, groupIds, refocusTarget } from "./refocus.ts";

/**
 * Keeps the keyboard on the button a person pressed when its panel republishes: the first control of
 * a form or card the press made, else the same button when the new view still has it, else the nearest one; `lost` runs when the view has no button left.
 */
export function useRefocus(
  model: PluginViewsModel,
  view: PublicView | undefined,
  lost: () => void,
): {
  readonly handle: (nodeId: string) => RefCallback<DirectHandle>;
  readonly remember: (nodeId: string) => void;
} {
  const handles = useRef(new Map<string, DirectHandle>());
  const panel = view === undefined ? "" : `${view.scope.pluginId}/${view.scope.viewId}`;
  const revision = view?.scope.viewRevision;
  // The effect below reads the view as of the render that ran it, not each republish of the same revision.
  const latest = useRef({ view, lost });
  useEffect(() => {
    latest.current = { view, lost };
  });
  useEffect(() => {
    const { view: current, lost: onLost } = latest.current;
    const pending = model.pendingFocus.current;
    if (current === undefined || pending === undefined || pending.panel !== panel) return;
    model.pendingFocus.current =
      pending.more === undefined || pending.more < 1
        ? undefined
        : { ...pending, more: pending.more - 1 };
    if (Date.now() - pending.at > REFOCUS_WINDOW_MS) return;
    const target =
      (pending.live === true && handles.current.has(pending.nodeId) ? pending.nodeId : undefined) ??
      freshTarget(pending, current.root, (id) => handles.current.has(id)) ??
      refocusTarget(
        pending,
        buttonIds(current.root).filter((id) => handles.current.has(id)),
      );
    if (target === undefined) onLost();
    else handles.current.get(target)?.focus();
    // The new view is what triggers this: its revision, or the panel appearing anew.
  }, [revision, panel, model]);
  return {
    handle: (nodeId) => (node) => {
      if (node === null) handles.current.delete(nodeId);
      else handles.current.set(nodeId, node);
    },
    remember: (nodeId) => {
      if (view === undefined) return;
      model.pendingFocus.current = {
        panel,
        nodeId,
        order: buttonIds(view.root),
        groups: groupIds(view.root),
        at: Date.now(),
      };
    },
  };
}
