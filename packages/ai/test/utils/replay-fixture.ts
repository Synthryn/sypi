import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Static, TSchema } from "typebox";
import { Check, Errors } from "typebox/value";

const REDACTED = "[REDACTED]";
const SENSITIVE_KEY = /authorization|api[_-]?key|token|secret|password|credential/iu;
const BEARER_CREDENTIAL = /\b(Bearer|Basic)\s+[^\s,;]+/giu;
const QUERY_CREDENTIAL = /\b(api[_-]?key|access[_-]?token|token|secret|password)=([^&#\s]+)/giu;
const COMMON_TOKEN =
  /\b(?:sk-[a-z0-9_-]{8,}|AIza[a-z0-9_-]{8,}|xox[baprs]-[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9_-]{8,}|github_pat_[a-z0-9_-]{8,})\b/giu;

let temporaryFileSequence = 0;

export interface ReplayFixture<TInteraction> {
  take(): TInteraction;
  assertExhausted(): void;
  readonly remaining: number;
}

function validationMessage(schema: TSchema, value: unknown): string {
  const firstError = [...Errors(schema, value)][0];
  if (!firstError) return "schema validation failed";
  return `${firstError.instancePath || "/"} ${firstError.message}`;
}

function redactString(value: string): string {
  return value
    .replace(BEARER_CREDENTIAL, "$1 [REDACTED]")
    .replace(QUERY_CREDENTIAL, "$1=[REDACTED]")
    .replace(COMMON_TOKEN, REDACTED);
}

export function redactReplayFixture(value: unknown): unknown {
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map(redactReplayFixture);
  if (typeof value !== "object" || value === null) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      SENSITIVE_KEY.test(key) ? REDACTED : redactReplayFixture(entry),
    ]),
  );
}

export function createReplayFixture<TSchemaType extends TSchema>(
  interactionSchema: TSchemaType,
  interactions: unknown,
): ReplayFixture<Static<TSchemaType>> {
  if (!Array.isArray(interactions)) {
    throw new Error("Replay fixture interactions must be an array");
  }

  const validated: Static<TSchemaType>[] = [];
  for (const [index, interaction] of interactions.entries()) {
    if (!Check(interactionSchema, interaction)) {
      throw new Error(
        `Invalid replay fixture interaction ${index}: ${validationMessage(interactionSchema, interaction)}`,
      );
    }
    validated.push(interaction);
  }

  let position = 0;
  return {
    take(): Static<TSchemaType> {
      if (position >= validated.length) {
        throw new Error("Replay fixture has no remaining interactions");
      }
      const interaction = validated[position];
      if (interaction === undefined) {
        throw new Error(`Replay fixture interaction ${position} is undefined`);
      }
      position += 1;
      return interaction;
    },
    assertExhausted(): void {
      const remaining = validated.length - position;
      if (remaining === 0) return;
      const suffix = remaining === 1 ? "interaction" : "interactions";
      throw new Error(`Replay fixture has ${remaining} unused ${suffix}`);
    },
    get remaining(): number {
      return validated.length - position;
    },
  };
}

export function writeReplayFixture(
  targetPath: string,
  interactionSchema: TSchema,
  interactions: unknown,
): void {
  createReplayFixture(interactionSchema, interactions);
  const serialized = `${JSON.stringify(redactReplayFixture(interactions), null, 2)}\n`;
  const temporaryPath = `${targetPath}.tmp-${process.pid}-${temporaryFileSequence}`;
  temporaryFileSequence += 1;

  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(temporaryPath, serialized, { encoding: "utf8", flag: "wx", mode: 0o600 });
  renameSync(temporaryPath, targetPath);
}
