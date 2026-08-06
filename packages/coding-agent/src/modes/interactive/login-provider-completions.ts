import { type AutocompleteItem, fuzzyFilter } from "@synthryn/sypi-tui";
import {
  type AuthSelectorProvider,
  formatAuthSelectorProviderType,
} from "./components/oauth-selector.ts";

export type LoginProviderCompletionOption = {
  id: string;
  name: string;
  authTypes: AuthSelectorProvider["authType"][];
};

const AUTH_TYPE_ORDER = { oauth: 0, api_key: 1 } satisfies Record<
  AuthSelectorProvider["authType"],
  number
>;

export function createFuzzyAutocompleteItems<T>(
  items: T[],
  prefix: string,
  getSearchText: (item: T) => string,
  toAutocompleteItem: (item: T) => AutocompleteItem,
): AutocompleteItem[] | null {
  const filtered = fuzzyFilter(items, prefix, getSearchText);
  if (filtered.length === 0) return null;
  return filtered.map(toAutocompleteItem);
}

export function getLoginProviderCompletionOptions(
  providerOptions: readonly AuthSelectorProvider[],
): LoginProviderCompletionOption[] {
  const byId = new Map<string, LoginProviderCompletionOption>();
  for (const provider of providerOptions) {
    const existing = byId.get(provider.id);
    if (existing) {
      if (!existing.authTypes.includes(provider.authType)) {
        existing.authTypes.push(provider.authType);
        existing.authTypes.sort((a, b) => AUTH_TYPE_ORDER[a] - AUTH_TYPE_ORDER[b]);
      }
      continue;
    }
    byId.set(provider.id, {
      id: provider.id,
      name: provider.name,
      authTypes: [provider.authType],
    });
  }
  return Array.from(byId.values()).toSorted((a, b) => a.name.localeCompare(b.name));
}

export function getLoginProviderSearchText(provider: LoginProviderCompletionOption): string {
  const authTypes = provider.authTypes
    .map((authType) => `${authType} ${formatAuthSelectorProviderType(authType)}`)
    .join(" ");
  return `${provider.id} ${provider.name} ${authTypes}`;
}

export function formatLoginProviderCompletionDescription(
  provider: LoginProviderCompletionOption,
): string {
  const authTypes = provider.authTypes.map(formatAuthSelectorProviderType).join("/");
  return provider.name === provider.id ? authTypes : `${provider.name} · ${authTypes}`;
}
