import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";

export interface OscConfig {
  hyperlinks: boolean;
  marks: boolean;
  progress: boolean;
}

export interface TerminalCaps {
  hyperlinks: boolean;
  marks: boolean;
  progress: boolean;
}

export function detectTerminal(
  env: Readonly<Record<string, string | undefined>>,
  isTTY: boolean,
): TerminalCaps;
export function hyperlink(uri: string, text: string): string;
export function promptMark(): string;
export function outputMark(): string;
export function commandFinishedMark(exitCode: number): string;
export function progressIndeterminate(): string;
export function progressClear(): string;
export function linkifyCitations(text: string, cwd: string): string;
export function readOscConfig(ctx: { readScopedSettings(name: string): unknown }): OscConfig;
export function createOscExtension(
  api: ExtensionAPI,
  options: {
    write(bytes: string): void;
    caps: TerminalCaps;
    readConfig(ctx: { readScopedSettings(name: string): unknown }): OscConfig;
  },
): void;
export default function osc(api: ExtensionAPI): void;
