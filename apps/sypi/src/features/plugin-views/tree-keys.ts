interface Option {
  readonly id: string;
}

/** Where the cursor stands: the option `from` names, else the first one, moved by `delta` and kept in range. */
export function moveCursor(options: readonly Option[], from: string | null, delta: number): number {
  const start = Math.max(
    0,
    options.findIndex((option) => option.id === from),
  );
  return Math.min(Math.max(start + delta, 0), Math.max(options.length - 1, 0));
}

/** An option is an open branch when the options right after it lie under its path. */
const isOpen = (options: readonly Option[], at: number): boolean => {
  const id = options[at]?.id;
  return id !== undefined && options[at + 1]?.id.startsWith(`${id}/`) === true;
};

/** The nearest option above `at` whose path holds it. */
const parentOf = (options: readonly Option[], at: number): string | undefined => {
  for (let index = at - 1; index >= 0; index--) {
    const id = options[index]?.id;
    if (id !== undefined && options[at]?.id.startsWith(`${id}/`) === true) return id;
  }
  return undefined;
};

/**
 * What a key does in a long list of options. Up and Down move the cursor; Enter and Space pick the
 * option under it. When the ids are `/`-separated paths the list reads as a tree: Right opens a
 * branch (or steps into an open one), Left closes an open branch (or steps out to its parent).
 * `undefined`: the key is not the list's.
 */
export function nextCursor(
  options: readonly Option[],
  current: string | undefined,
  key: string,
): { readonly pick?: string; readonly move?: string } | undefined {
  const at = moveCursor(options, current ?? null, 0);
  const id = options[at]?.id;
  if (id === undefined) return undefined;
  const move = (delta: number) => ({ move: options[moveCursor(options, id, delta)]?.id ?? id });
  switch (key) {
    case "ArrowDown":
      return move(1);
    case "ArrowUp":
      return move(-1);
    case "Enter":
    case " ":
      return { pick: id };
    case "ArrowRight":
      return isOpen(options, at) ? move(1) : { pick: id };
    case "ArrowLeft": {
      if (isOpen(options, at)) return { pick: id };
      const parent = parentOf(options, at);
      return parent === undefined ? {} : { move: parent };
    }
    default:
      return undefined;
  }
}
