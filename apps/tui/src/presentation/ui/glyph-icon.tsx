/** @jsxImportSource @sytui/react */
import { Icon, Text } from "@sytui/react";

export interface GlyphIconProps {
  /** Bundled vector icon painted on graphics routes. */
  readonly name: string;
  /** Printable-ASCII stand-in drawn on cell routes; also the icon's accessible label. */
  readonly ascii: string;
  readonly className?: string;
}

/** A bundled vector icon with a plain ASCII cell fallback; two cells wide on every route. */
export function GlyphIcon({ name, ascii, className }: GlyphIconProps) {
  const style = className === undefined ? {} : { className };
  return (
    <Icon
      name={name}
      label={ascii}
      {...style}
      cellFallback={<Text text={`${ascii} `} {...style} />}
    />
  );
}
