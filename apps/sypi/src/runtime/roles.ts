import type {
  PluginManifestProvision,
  PluginRole,
} from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { createStore } from "../state/create-store.ts";

/** A package and its own command that fill a role. */
export interface RoleProvider {
  readonly package: string;
  readonly command: string;
}

/** Package id -> the roles it fills; filled from the enabled installed extensions, empty until they are listed. */
export const pluginProviders = createStore<
  readonly (RoleProvider & { readonly role: PluginRole })[]
>([]);

/** Replaces the providers with those the enabled extensions declare. */
export function setPluginProviders(
  installed: readonly {
    readonly id: string;
    readonly enabled?: boolean;
    readonly provides?: readonly PluginManifestProvision[];
  }[],
): void {
  const next = installed.flatMap(({ id, enabled, provides }) =>
    enabled === false ? [] : (provides ?? []).map((item) => ({ package: id, ...item })),
  );
  // Readers re-list the extensions when the providers change: an unchanged list must not notify,
  // or listing and notifying chase each other and the client never goes idle.
  if (JSON.stringify(next) !== JSON.stringify(pluginProviders.get())) pluginProviders.set(next);
}

/** The package that fills `role`: the first by package id when several do. */
export const providerOf = (role: PluginRole): RoleProvider | undefined =>
  pluginProviders
    .get()
    .filter((item) => item.role === role)
    .toSorted((a, b) => a.package.localeCompare(b.package))[0];
