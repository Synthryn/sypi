/** @jsxImportSource @sytui/react */
import { Text } from "@sytui/react";

/**
 * One-row keyboard hint (`Ctrl+K`). WRAP recipe; swap to `Kbd` from `@sytui/react` once the
 * pinned SyTUI ships it. The filled pill stands in for the `kbd` alias border, which would
 * cost two extra rows in a cell terminal.
 */
export function KeyCap({ keys }: { readonly keys: string }) {
  return <Text className="bg-raised fg-muted rounded-sm px-1" text={keys} />;
}
