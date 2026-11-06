/** @jsxImportSource @sytui/react */
import { Input, Stack } from "@sytui/react";
import type { TextInputController } from "sytui/ui";
import { GlyphIcon } from "./glyph-icon.tsx";
import { KeyCap } from "./key-cap.tsx";

export interface SearchFieldProps {
  readonly label: string;
  readonly placeholder: string;
  readonly controller: TextInputController;
  /** Trailing keyboard hint, e.g. `Ctrl+K`. */
  readonly keys?: string;
  readonly disabled?: boolean;
}

/** Bordered search input with a leading glyph and trailing keycap. WRAP recipe over `Input`; swap to the SyTUI Input leading/trailing slots when pinned. */
export function SearchField({ label, placeholder, controller, keys, disabled }: SearchFieldProps) {
  return (
    <Stack
      className="row items-center border border-border rounded-md bg-canvas gap-1 px-1"
      direction="row"
    >
      <GlyphIcon name="search" ascii="/" className="fg-muted" />
      <Input
        className="grow min-w-0"
        label={label}
        placeholder={placeholder}
        controller={controller}
        {...(disabled === undefined ? {} : { disabled })}
      />
      {keys === undefined ? null : <KeyCap keys={keys} />}
    </Stack>
  );
}
