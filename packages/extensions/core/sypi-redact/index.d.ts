import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
export declare function entropy(value: string): number;
export declare function isSecretFile(path: string): boolean;
export declare function maskValue(real: string): string;
export declare function maskContent(text: string): { masked: string; map: Map<string, string> };
export declare class SecretMemory {
  remember(value: string): void;
  recalls(value: string): boolean;
  readonly size: number;
}
export declare class Allowlist {
  constructor(values?: readonly string[], patterns?: readonly string[]);
  allows(value: string): boolean;
}
export declare function redactContent(
  content: unknown,
  memory: SecretMemory,
  allow: Allowlist,
): { content: unknown[]; hadText: boolean; changed: boolean };
export default function redact(pi: ExtensionAPI): void;
