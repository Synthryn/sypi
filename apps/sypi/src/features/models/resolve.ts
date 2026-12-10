import {
  MODEL_ROLES,
  type ModelControls,
  type ModelRole,
} from "../../../../../packages/protocol/src/model-controls.ts";
import type { RoleBinding } from "../../config/domains/model-roles.ts";
import type { EffortLevel } from "../../config/domains/model-tuning.ts";
import type { ModelEntry, ModelListing, ModelsSource } from "../../runtime/models.ts";
import { controlsFor, withLevel } from "../effort/model.ts";
import { searchItems } from "./search.ts";

export type ModelChoice =
  | { readonly ok: true; readonly entry: ModelEntry; readonly effort?: string }
  | { readonly ok: false; readonly reason: string };

const CANDIDATES = 8;
const fail = (reason: string): ModelChoice => ({ ok: false, reason });
const describe = (entries: readonly ModelEntry[]): string =>
  `${entries
    .slice(0, CANDIDATES)
    .map((entry) => `${entry.providerLabel}: ${entry.name} [${entry.key}]`)
    .join("; ")}${entries.length > CANDIDATES ? `; and ${entries.length - CANDIDATES} more` : ""}`;

/** Why `id` is not listed when an account's own settings leave it out; `undefined` otherwise. */
export function withheld(listing: ModelListing, id: string): string | undefined {
  if (!listing.ok) return undefined;
  const account = listing.narrowed?.find((narrowed) => narrowed.models.includes(id));
  return account === undefined
    ? undefined
    : `"${id}" is not allowed by your ${account.provider} account. ${account.notice}`;
}

/**
 * The model a person means by `query`: an exact key or id, then an exact name, then a role
 * (`fast`, `slow`, ...) bound in Settings, then a search by words. A query that several models
 * answer is refused with the candidates named, never guessed.
 */
export async function resolveModel(
  query: string,
  source: Pick<ModelsSource, "models" | "refs">,
  roles: Readonly<Partial<Record<ModelRole, RoleBinding>>>,
): Promise<ModelChoice> {
  const listing = await source.models();
  if (!listing.ok) return fail(listing.reason);
  const { models } = listing;
  if (models.length === 0) return fail("no model is available: sign in to a provider first");
  const wanted = query.toLowerCase();
  const exact = [
    models.filter((entry) => entry.key === query),
    models.filter((entry) => entry.model === query),
    models.filter((entry) => entry.name.toLowerCase() === wanted),
  ].find((found) => found.length > 0);
  const named = (found: readonly ModelEntry[], what: string): ModelChoice =>
    found.length === 1 && found[0] !== undefined
      ? { ok: true, entry: found[0] }
      : fail(
          `"${query}" ${what} ${found.length} models: ${describe(found)}; give the key in brackets`,
        );
  if (exact !== undefined) return named(exact, "is the id or name of");
  // An id the account leaves out would otherwise only match its neighbours by words.
  const left = withheld(listing, query);
  if (left !== undefined) return fail(left);
  const role = MODEL_ROLES.find((candidate) => candidate === query);
  if (role !== undefined) {
    const binding = roles[role];
    if (binding === undefined)
      return fail(`no model is bound to the ${role} role; choose one in Settings`);
    for (const entry of models) {
      const refs = await source.refs(entry);
      if (refs.ok && refs.credential === binding.credential && refs.model === binding.model) {
        return { ok: true, entry, ...(binding.effort === "" ? {} : { effort: binding.effort }) };
      }
    }
    return fail(`the model bound to the ${role} role is not available`);
  }
  const hits = searchItems(
    models.map((entry) => ({
      id: entry.key,
      label: entry.name,
      keywords: `${entry.model} ${entry.provider} ${entry.providerLabel}`,
    })),
    query,
  );
  if (hits.length === 0) return fail(`no model matches "${query}"`);
  return named(
    models.filter((entry) => hits.some((hit) => hit.id === entry.key)),
    "matches",
  );
}

/**
 * Puts the session on the model `--model` names and the effort `--effort` names; one choice
 * through the model source. Returns the reason it could not, or `undefined`. Nothing is
 * switched unless both are valid.
 */
export async function applyLaunchModel(
  source: ModelsSource,
  config: {
    readonly roles: Readonly<Partial<Record<ModelRole, RoleBinding>>>;
    readonly effortBudgets: Readonly<Partial<Record<EffortLevel, number>>>;
  },
  asked: { readonly model: string | undefined; readonly effort: string | undefined },
): Promise<string | undefined> {
  let entry: ModelEntry | undefined;
  let roleEffort: string | undefined;
  if (asked.model !== undefined) {
    const choice = await resolveModel(asked.model, source, config.roles);
    if (!choice.ok) return choice.reason;
    ({ entry, effort: roleEffort } = choice);
  } else {
    const listing = await source.models();
    if (!listing.ok) return listing.reason;
    entry = listing.models.find((candidate) => candidate.key === listing.current);
    if (entry === undefined) return "--effort needs a model: none is selected";
  }
  let level: ModelControls | undefined;
  if (asked.effort !== undefined) {
    // The model's own word wins, so a level beyond low/medium/high/max (xhigh, minimal) works as listed.
    level = entry.efforts.includes(asked.effort)
      ? { effort: asked.effort }
      : controlsFor(asked.effort as EffortLevel, entry, config.effortBudgets);
    if (level === undefined) {
      return entry.efforts.length > 0
        ? `${entry.name} takes ${entry.efforts.join(", ")}, not ${asked.effort}`
        : entry.budget === undefined
          ? `${entry.name} has no effort control`
          : `${entry.name} takes a thinking budget: set effort.budgets for ${asked.effort}`;
    }
  } else if (roleEffort !== undefined && entry.efforts.includes(roleEffort)) {
    level = { effort: roleEffort };
  }
  const previous = asked.model === undefined ? await source.controls() : undefined;
  const chosen = await source.select(entry, withLevel(previous, level, entry), false);
  return chosen.ok ? undefined : chosen.reason;
}
