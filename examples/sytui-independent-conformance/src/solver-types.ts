import type { JsonObject, JsonValue } from "./json.js";

export interface CorpusReport {
  readonly semantic: readonly VectorResult[];
  readonly layout: readonly VectorResult[];
  readonly frames: readonly VectorResult[];
  readonly transactions: readonly VectorResult[];
  readonly fixtureIdentity: string;
}

export interface RecoveryReport {
  readonly scenarios: readonly RecoveryResult[];
  readonly fixtureIdentity: string;
}

export interface VectorResult {
  readonly id: string;
  readonly status: "agreed" | "mismatch";
  readonly reason: string | null;
  readonly output: JsonValue;
}

export interface RecoveryResult {
  readonly id: string;
  readonly status: "agreed" | "refused";
  readonly expectedOutcome: string;
  readonly actualOutcome: string;
  readonly state: JsonObject;
  readonly parity: "paired-command" | "not-applicable";
  readonly reason: string | null;
}
