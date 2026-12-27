import { useEffect, type ReactElement, type ReactNode, type RefObject } from "react";
import { Popover, type DirectHandle } from "@synthryn/sytui";
import { useContextTarget, type ContextTargetProps } from "../context-menu/target.ts";
import { AttachMenu } from "./attach-menu.tsx";
import type { InterruptState } from "./exit-keys.ts";
import { PasteMenu } from "./paste-menu-view.tsx";
import type { useAttachMenu } from "./use-attach-menu.ts";
import type { usePasteMenu } from "./use-paste-menu.ts";

interface Menus {
  readonly input: RefObject<DirectHandle | null>;
  readonly pasteMenu: ReturnType<typeof usePasteMenu>;
  readonly attach: ReturnType<typeof useAttachMenu>;
}

/**
 * The composer box's own handlers: its context menu target and focus on a press anywhere in it.
 * Also tells Ctrl+C how to close the menu that is open here.
 */
export function useComposerBox({
  input,
  pasteMenu,
  attach,
  interrupt,
}: Menus & { readonly interrupt: InterruptState | undefined }): ContextTargetProps {
  const target = useContextTarget("composer", null);
  useEffect(() => {
    if (interrupt === undefined) return;
    interrupt.closeMenu = () => {
      if (pasteMenu.open) void pasteMenu.pick("chip");
      else if (attach.open !== undefined) attach.close();
      else return false;
      return true;
    };
    return () => {
      interrupt.closeMenu = () => false;
    };
  });
  return {
    ...target,
    onPointerDown: (event) => {
      input.current?.focus();
      target.onPointerDown?.(event);
    },
  };
}

/** The paste or attachment menu when one is open, otherwise `children` (the completion list). */
export function ComposerMenus({
  input,
  pasteMenu,
  attach,
  children,
}: Menus & { readonly children: ReactNode }): ReactElement {
  if (pasteMenu.open)
    return (
      <PasteMenu
        selected={pasteMenu.picked}
        onPick={(choice) => {
          input.current?.focus();
          void pasteMenu.pick(choice);
        }}
      />
    );
  if (attach.open === undefined) return <>{children}</>;
  return (
    // Modal, so a press outside closes it; its rows take no focus, so the keys stay in the field.
    <Popover
      isOpen
      triggerRef={input}
      placement="top start"
      offset={0}
      className="flex flex-col max-w-full"
      onOpenChange={(next) => {
        if (!next) attach.close();
      }}
    >
      <AttachMenu
        options={attach.options}
        selected={attach.open}
        onPick={attach.pick}
        onHover={attach.hover}
        onClose={() => {
          input.current?.focus();
          attach.close();
        }}
      />
    </Popover>
  );
}
