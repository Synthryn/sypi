import type { SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("sheets", "Text", "Full-screen sheets", {
  hints: [
    "Key hints",
    "Esc close  Tab next field  Enter press",
    "Key hints under every full-screen sheet (extensions, MCP, permissions, destinations, tokens, Git host): pairs of key, two spaces, meaning.",
  ],
});

export const SHEETS_SETTINGS = [...labels.list] as const;

export type SheetsConfig = ReturnType<typeof labels.read>;

export function sheetsConfig(get: <T>(definition: SettingDefinition<T>) => T): SheetsConfig {
  return labels.read(get);
}
