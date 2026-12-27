import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { IconButton } from "../../ui/button.tsx";
import { contextMenus } from "../context-menu/controller.ts";
import type { ContextTargetProps } from "../context-menu/target.ts";

/** A call's More button: opens its context menu by a tap; nothing without context menus. */
export function ToolMore({
  target,
  toolCallId,
}: {
  readonly target: ContextTargetProps;
  readonly toolCallId: string;
}): ReactElement | null {
  const { config } = useEnvironment();
  const element = target.ref;
  if (element === undefined) return null;
  return (
    <IconButton
      icon="more"
      variant="quiet"
      label={config.contextMenu.ariaLabel}
      testId={`tool-more-${toolCallId}`}
      onPress={() =>
        void contextMenus.openOn({ ref: { kind: "tool", payload: { toolCallId } }, element })
      }
    />
  );
}
