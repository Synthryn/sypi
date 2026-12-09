import type { ProviderEntry } from "../../runtime/models.ts";

const ROUTE = "route.";
/** The `route.*` settings a provider asks for one by one; null when it takes a JSON document. */
export function routeSettingsOf(provider: ProviderEntry | undefined): string[] | null {
  const requires = provider?.requires ?? [];
  return requires.length > 0 && requires.every((name) => name.startsWith(ROUTE))
    ? requires.map((name) => name.slice(ROUTE.length))
    : null;
}

/**
 * The https origin a provider that asks for `route.url` and `route.confirm` would send prompts to;
 * undefined for anything else, a loopback http address included (it needs no confirmation).
 */
export function remoteOrigin(
  provider: ProviderEntry | undefined,
  url: string | undefined,
): string | undefined {
  if (!routeSettingsOf(provider)?.includes("confirm")) return undefined;
  try {
    const parsed = new URL((url ?? "").trim());
    return parsed.protocol === "https:" ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

/** A signed-in label is taken: the form offers the next free one so signing in adds an account. */
export function freeLabel(label: string, provider: ProviderEntry): string {
  const taken = new Set(provider.accounts.map((account) => account.accountId));
  let next = label;
  for (let n = 2; taken.has(next); n++) next = `${label}-${n}`;
  return next;
}
