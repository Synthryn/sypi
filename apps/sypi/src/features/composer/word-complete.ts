const TAIL = /(?<![\p{L}\p{N}_-])[\p{L}_][\p{L}\p{N}_-]*$/u;

/**
 * The word a package's vocabulary (`composerWords`: shortest prefix, then words best first) completes
 * the draft's last word to, or undefined. Only a word being typed at the very end of the draft is
 * completed, and only once it is at least the offered shortest prefix long.
 */
export function completeWord(draft: string, vocabulary: string): string | undefined {
  const prefix = TAIL.exec(draft)?.[0];
  if (prefix === undefined || vocabulary === "") return undefined;
  const [shortest, ...words] = vocabulary.split(" ");
  if (prefix.length < (Number(shortest) || 1)) return undefined;
  return words.find((word) => word.length > prefix.length && word.startsWith(prefix));
}
