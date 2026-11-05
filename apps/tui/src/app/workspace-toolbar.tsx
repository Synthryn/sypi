/** @jsxImportSource @sytui/react */
import { Stack, Text, type UIActionHandler } from "@sytui/react";
import { OwnedAction } from "../presentation/owned-actions.tsx";
import { cx, type UIActionBinding } from "sytui/ui";
import type { ReactElement } from "react";
import {
  appearanceTextColor,
  displayAppearanceText,
  type PresentationPalette,
} from "../presentation/select.ts";

/** Everything Minimal's command host shows: transient notices only; controls live in the palette and status line. */
export interface WorkspaceToolbarView {
  readonly palette: PresentationPalette;
  /** Whether the palette paints the notices; Minimal without an appearance stays unpainted. */
  readonly applyPalette: boolean;
  readonly notices: readonly string[];
  readonly bindings: readonly UIActionBinding[];
  readonly ids: { readonly keys: string };
  /** Commands the host's key bindings carry; owned while it is mounted. */
  readonly actions?: Readonly<Record<string, UIActionHandler>>;
}

/** Minimal's command host: owns the workspace commands and shows transient notices. */
export function WorkspaceToolbar({ view }: { view: WorkspaceToolbarView }): ReactElement {
  const { palette, applyPalette } = view;
  return (
    <Stack
      id={view.ids.keys}
      {...(applyPalette
        ? {
            style: {
              paint: {
                background: palette.canvasMinimal ?? palette.canvas,
                foreground: appearanceTextColor(
                  palette.muted,
                  palette.canvasMinimal ?? palette.canvas,
                  palette.contrast,
                ),
              },
            },
          }
        : {})}
      className={cx("col", "w-full", "px-2")}
      direction="column"
      gap={0}
      bindings={view.bindings}
    >
      {Object.entries(view.actions ?? {}).map(([commandId, handler]) => (
        <OwnedAction key={commandId} commandId={commandId} onAction={handler} />
      ))}
      {view.notices.map((notice, index) => (
        <Text
          key={index}
          text={displayAppearanceText(notice, palette.textDisplay)}
          {...(applyPalette ? {} : { className: "fg-muted" })}
        />
      ))}
    </Stack>
  );
}
