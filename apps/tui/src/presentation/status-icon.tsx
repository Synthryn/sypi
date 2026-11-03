/** @jsxImportSource @sytui/react */

import { Icon, Text } from "@sytui/react";
import type { ReactElement } from "react";
import type { UIElement } from "sytui";

/** The SyPi status vocabulary: a bundled stroke icon and the plain glyph the cell route shows. */
const STATUS_ICONS = {
  ok: { name: "check", glyph: "✓" },
  warn: { name: "warning", glyph: "!" },
  error: { name: "error", glyph: "✗" },
  info: { name: "info", glyph: "i" },
  run: { name: "play", glyph: "▶" },
  stop: { name: "close", glyph: "×" },
  profile: { name: "user", glyph: "●" },
  file: { name: "file", glyph: "▪" },
} as const;

export type StatusIconKind = keyof typeof STATUS_ICONS;

/**
 * A one-row status icon. Graphics routes paint the bundled icon in the node's text color;
 * cell routes show the glyph as text so the status stays readable without graphics or color.
 */
export function StatusIcon({
  kind,
  className,
}: {
  readonly kind: StatusIconKind;
  readonly className?: string;
}): ReactElement {
  const { name, glyph } = STATUS_ICONS[kind];
  // The React binding renders a fallback slot as a React child, though its prop type says UIElement.
  const fallback = (
    <Text text={glyph} {...(className === undefined ? {} : { className })} />
  ) as unknown as UIElement;
  return (
    <Icon name={name} {...(className === undefined ? {} : { className })} cellFallback={fallback} />
  );
}
