import { isRecord } from "../../../../../packages/protocol/src/value-guards.ts";

export type Json = Record<string, unknown>;

export const record = (value: unknown): Json | undefined => (isRecord(value) ? value : undefined);
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
