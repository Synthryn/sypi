import { createStore } from "../../state/create-store.ts";
import { packageName } from "./plugin-text.ts";

/** What an installed package asks to be called, and its tools' human titles by tool id. */
export interface PluginNaming {
  readonly name: string;
  readonly tools: Readonly<Record<string, string>>;
}

/** Package id -> naming, filled from the installed extensions; empty until they are listed. */
export const pluginNames = createStore<Readonly<Record<string, PluginNaming>>>({});

/** Replaces the names with those the installed extensions declare. */
export function setPluginNames(
  installed: readonly {
    readonly id: string;
    readonly displayName?: string;
    readonly tools: readonly { readonly name: string; readonly title?: string }[];
  }[],
): void {
  pluginNames.set(
    Object.fromEntries(
      installed.map((extension) => [
        extension.id,
        {
          name: extension.displayName ?? packageName(extension.id),
          tools: Object.fromEntries(
            extension.tools.flatMap((tool) =>
              tool.title === undefined ? [] : [[tool.name, tool.title]],
            ),
          ),
        },
      ]),
    ),
  );
}

/** The package's display name: what it declared, else its id set as words. */
export const displayNameOf = (names: Readonly<Record<string, PluginNaming>>, id: string): string =>
  names[id]?.name ?? packageName(id);

/** A tool call named `<package>.<tool>` split by the installed package that owns it; `undefined` for any other name. */
export function toolNaming(
  names: Readonly<Record<string, PluginNaming>>,
  callName: string,
): { readonly package: string; readonly tool: string } | undefined {
  const id = Object.keys(names)
    .filter((candidate) => callName.startsWith(`${candidate}.`))
    .toSorted((a, b) => b.length - a.length)[0];
  if (id === undefined) return undefined;
  const tool = callName.slice(id.length + 1);
  // A manifest keys a title by the tool's contribution id, which may or may not carry the package prefix.
  const titles = names[id]?.tools;
  return {
    package: names[id]?.name ?? packageName(id),
    tool: titles?.[tool] ?? titles?.[callName] ?? titles?.[`${id}.${tool}`] ?? tool,
  };
}
