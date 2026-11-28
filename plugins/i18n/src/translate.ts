import { randomUUID } from "node:crypto";
import type {
  ChildRoleBinding,
  ChildWorkLimits,
  ChildWorkSnapshot,
  PluginHostEffectSpec,
} from "sypi/sdk/host";
import type { Missing } from "./compare.ts";
import type { Configuration } from "./config.ts";
import { localeName } from "./discover.ts";
import type { Scan } from "./scanner.ts";
import { mismatch, placeholders } from "./placeholders.ts";

export type Effect = (spec: PluginHostEffectSpec) => Promise<unknown>;

interface Offered {
  contextRevision: string;
  roles: ChildRoleBinding[];
  effectiveLimits: ChildWorkLimits;
}
/** One `child.await` is capped by the host, so a long child is awaited again this many times. */
const AWAITS = 20;

export const SETUP =
  "Translating needs a child role. Enable the i18n package in a profile (its default role translator is then bound to the profile's model), or bind one under Plugins > Child work with the i18n.sync contribution.";

async function settle(effect: Effect, parentRunId: string, childRunId: string) {
  let failure: unknown;
  for (let attempt = 0; attempt < AWAITS; attempt++) {
    try {
      return (await effect({ kind: "child.await", parentRunId, childRunId })) as ChildWorkSnapshot;
    } catch (error) {
      failure = error;
      const status = (await effect({ kind: "child.status", parentRunId, childRunId }).catch(
        () => undefined,
      )) as ChildWorkSnapshot | undefined;
      if (!status) throw error;
      if (status.lifecycle === "terminal") return status;
    }
  }
  throw failure;
}

export interface Pair {
  readonly key: string;
  readonly text: string;
}

/** The task for one batch: numbered strings, so a key is never in the child's way. */
export function task(batch: readonly Pair[], from: string, to: string): string {
  const strings = Object.fromEntries(batch.map((pair, at) => [String(at + 1), pair.text]));
  return [
    `Translate these interface strings from ${from} to ${to}.`,
    "Keep every placeholder exactly as written ({name}, {{name}}, %s, %d, %{name}, and the names inside {count, plural, ...}); keep punctuation, capitalisation style and any markup.",
    "Reply with only a JSON object that maps each number to its translation.",
    JSON.stringify(strings, null, 1),
  ].join("\n\n");
}

/** The translations in a child's reply that are usable: text, and the source's placeholders. */
export function parseReply(reply: string, batch: readonly Pair[]) {
  const values = new Map<string, string>();
  let rejected = 0;
  let object: unknown;
  try {
    object = JSON.parse(reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1));
  } catch {
    return { values, rejected: batch.length };
  }
  const given = (object ?? {}) as Record<string, unknown>;
  batch.forEach((pair, at) => {
    const value = given[String(at + 1)];
    if (typeof value !== "string" || value.trim() === "") {
      rejected++;
      return;
    }
    const diff = mismatch(placeholders(pair.text), placeholders(value));
    if (diff.missing.length > 0 || diff.unexpected.length > 0) rejected++;
    else values.set(pair.key, value);
  });
  return { values, rejected };
}

/** Translations by source key from the translator role; keys it could not translate are not in the map. */
export async function translate(
  effect: Effect,
  parentRunId: string,
  pairs: readonly Pair[],
  from: string,
  to: string,
  config: Configuration,
): Promise<{ values: Map<string, string>; notes: string[] }> {
  const offered = (await effect({ kind: "child.roles", parentRunId })) as unknown as Offered;
  const role = offered.roles.find((item) => item.roleId === config.translateRole);
  if (!role)
    throw new Error(
      offered.roles.length === 0
        ? SETUP
        : `The role "${config.translateRole}" is not offered. Offered roles: ${offered.roles.map((item) => item.roleId).join(", ")}. Set translateRole in the package settings.`,
    );
  const values = new Map<string, string>();
  const notes: string[] = [];
  let rejected = 0;
  let failed = 0;
  for (let at = 0; at < pairs.length; at += config.translateBatch) {
    const batch = pairs.slice(at, at + config.translateBatch);
    try {
      const started = (await effect({
        kind: "child.start",
        parentRunId,
        expectedContextRevision: offered.contextRevision,
        delegationKey: `i18n-${randomUUID()}`,
        roleId: role.roleId,
        expectedRoleBindingRevision: role.revision,
        task: task(batch, from, to),
        context: [],
      })) as unknown as ChildWorkSnapshot;
      const child = await settle(effect, parentRunId, started.child.execution.runId);
      const parsed = parseReply(child.result?.text ?? "", batch);
      for (const [key, value] of parsed.values) values.set(key, value);
      rejected += parsed.rejected;
    } catch (error) {
      failed += batch.length;
      notes.push(`A request failed (${String(error).slice(0, 120)}).`);
    }
  }
  if (rejected > 0)
    notes.push(
      `${rejected} translation${rejected === 1 ? " was" : "s were"} unusable (empty, or a placeholder changed) and left as source copies.`,
    );
  if (failed > 0) notes.push(`${failed} key${failed === 1 ? "" : "s"} were left as source copies.`);
  return { values, notes };
}

/** Translates the missing keys' source texts into the locale. */
export function translateMissing(
  effect: Effect,
  parentRunId: string,
  scan: Scan,
  missing: readonly Missing[],
  locale: string,
  config: Configuration,
) {
  const source = scan.report.source;
  const pairs = missing
    .flatMap((item) => item.keys)
    .map((key) => {
      const slot = source?.slots.get(key);
      return { key, text: slot ? slot.entry.value || (slot.entry.origin ?? "") : "" };
    })
    .filter((pair) => pair.text !== "");
  return translate(
    effect,
    parentRunId,
    pairs,
    source ? localeName(source.code) : config.sourceLocale,
    localeName(locale),
    config,
  );
}
