import type { Configuration } from "./config.ts";
import { SnippetError } from "./host.ts";
import { refOf, tagsOf, type Draft, type Store } from "./store.ts";

export interface Keeping extends Draft {
  readonly overwrite: boolean;
}

/** Splits `folder/name` at the last slash; without one the default folder applies. */
export function placed(ref: string, defaultFolder: string): { folder: string; name: string } {
  const at = ref.lastIndexOf("/");
  return at < 0
    ? { folder: defaultFolder, name: ref }
    : { folder: ref.slice(0, at), name: ref.slice(at + 1) };
}

/** `<name> <text>` from `/snip save`: the name may be in double quotes, and may carry its folder. */
export function parseSave(rest: string, defaultFolder: string): Keeping {
  const quoted = /^"([^"]+)"\s*/u.exec(rest);
  const word = quoted ?? /^(\S+)\s*/u.exec(rest);
  const body = word === null ? "" : rest.slice(word[0].length);
  if (word === null || body.trim() === "")
    throw new SnippetError('Use /snip save <name> <text> ("quoted name" when it has spaces).');
  return {
    ...placed(word[1] as string, defaultFolder),
    tags: [],
    description: "",
    language: "",
    body,
    overwrite: false,
  };
}

/** Saves a snippet for the person or the model; a name that exists is refused unless `overwrite`. */
export function keep(
  store: Store,
  config: Configuration,
  given: Keeping,
): { ref: string; summary: string } {
  const draft: Draft = {
    ...given,
    folder: given.folder === "" ? config.defaultFolder : given.folder,
    tags: tagsOf(given.tags),
  };
  const ref = refOf(draft);
  const old = store.find(ref);
  if (old !== undefined && !given.overwrite)
    throw new SnippetError(`There is already a snippet “${ref}”; say overwrite to replace it.`);
  const done = store.save(draft, old && refOf(old));
  return { ref, summary: `${done === "created" ? "Saved" : "Updated"} “${ref}”.` };
}
