import { useEffect, useId, useMemo, useRef, type RefObject } from "react";
import type { DirectHandle, DirectPointerEvent, DirectStateEvent } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { contextMenus, type Candidate } from "./controller.ts";
import type { TargetRef } from "./registry.ts";

/**
 * Props that make an element a menu target: spread them on a `div`. They hold only an id
 * while menus are off or no menu feature is installed. Otherwise the element
 * opens the menu on a secondary press, and reports focus and hover so the key finds it.
 */
export interface ContextTargetProps {
  readonly id?: string;
  readonly ref?: RefObject<DirectHandle | null>;
  readonly tabIndex?: number;
  readonly onClick?: () => void;
  readonly onPointerDown?: (event: DirectPointerEvent) => void;
  readonly onHoverStart?: (event: DirectStateEvent) => void;
  readonly onHoverEnd?: (event: DirectStateEvent) => void;
  readonly onFocusWithin?: (event: DirectStateEvent) => void;
  readonly onBlurWithin?: (event: DirectStateEvent) => void;
}

export function useContextTarget(kind: string, payload: unknown): ContextTargetProps {
  const { config } = useEnvironment();
  const { enabled, rightClick, focusMessages } = config.contextMenu;
  const element = useRef<DirectHandle | null>(null);
  const id = `ctx-${useId()}`;
  const candidate = useRef<Candidate>({ ref: { kind, payload }, element });
  candidate.current.ref = { kind, payload } satisfies TargetRef;
  useEffect(() => {
    const mine = candidate.current;
    return () => {
      contextMenus.focused.delete(mine);
      if (contextMenus.hovered === mine) contextMenus.hovered = undefined;
    };
  }, []);
  const active = enabled && contextMenus.installed > 0;
  return useMemo(() => {
    // The menu anchors to this id, and an element keeps the id it was first drawn with.
    if (!active) return { id };
    const mine = candidate.current;
    return {
      id,
      ref: element,
      ...(kind === "message" && focusMessages ? { tabIndex: 0 } : {}),
      onPointerDown: (event: DirectPointerEvent) => {
        if (rightClick && event.button === "secondary") {
          contextMenus.openAt(mine, event.target, event.column, event.row);
        }
      },
      onHoverStart: () => {
        contextMenus.hovered = mine;
      },
      onFocusWithin: () => void contextMenus.focused.add(mine),
      onBlurWithin: () => void contextMenus.focused.delete(mine),
    };
  }, [active, id, kind, rightClick, focusMessages]);
}
