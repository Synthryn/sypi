/** @jsxImportSource @sytui/react */
import { Input, Stack, Text } from "@sytui/react";
import type { TextInputController } from "sytui/ui";
import { KeyCap } from "./key-cap.tsx";

export interface SearchFieldProps {
  readonly label: string;
  readonly placeholder: string;
  readonly controller: TextInputController;
  /** Trailing keyboard hint, e.g. `Ctrl+K`. */
  readonly keys?: string;
  readonly ascii?: boolean;
  readonly disabled?: boolean;
}

/** Bordered search input with a leading glyph and trailing keycap. WRAP recipe over `Input`; swap to the SyTUI Input leading/trailing slots when pinned. */
export function SearchField({
  label,
  placeholder,
  controller,
  keys,
  ascii,
  disabled,
}: SearchFieldProps) {
  return (
    <Stack
      className="row items-center border border-border rounded-md bg-canvas px-1"
      direction="row"
      gap={1}
    >
      <Text className="fg-muted" text={ascii ? "/" : "⌕"} />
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
