/** Notices the runtime puts ahead of a turn's text in every round; a round's saved row has none. */
const NOTICES = /^(?:\[SyPi (?:warning|note)\] [^\n]*\n)+/u;

/** What a saved row has in place of a secret; progress brings the words as the model wrote them. */
const MASK = /\[redacted(?::\d+)?\]/gu;
/** What a mask may stand for: one unbroken value, or a private key with its lines. */
const SECRET = /^(?:\S+|-----BEGIN [\s\S]+)$/u;

/** `grown` for a saved text with masks where `shown` still has the secrets. */
function grownPastMasks(shown: string, saved: string): string | undefined {
  const masks = [...saved.matchAll(MASK)];
  const start = masks[0]?.index;
  if (start === undefined || !shown.startsWith(saved.slice(0, start))) return undefined;
  let read = start;
  for (const [index, mask] of masks.entries()) {
    const from = mask.index + mask[0].length;
    const to = masks[index + 1]?.index;
    const words = saved.slice(from, to);
    const next = to === undefined ? -1 : shown.indexOf(words, read + 1);
    if (next !== -1) {
      if (!SECRET.test(shown.slice(read, next))) return undefined;
      read = next + words.length;
      continue;
    }
    // `shown` ends in the secret or in the words after it.
    const rest = shown.slice(read);
    if (rest === "") return saved.slice(mask.index);
    let size = Math.min(words.length, rest.length - 1);
    while (!rest.endsWith(words.slice(0, size))) size--;
    return SECRET.test(rest.slice(0, rest.length - size)) ? saved.slice(from + size) : undefined;
  }
  return undefined;
}

/** What `next` adds to `shown` when it is the same text further on; `undefined` when it is another text. */
export function grown(shown: string, next: string): string | undefined {
  if (next.startsWith(shown)) return next.slice(shown.length);
  const before = shown.replace(NOTICES, "");
  const after = next.replace(NOTICES, "");
  return after.startsWith(before) ? after.slice(before.length) : grownPastMasks(before, after);
}

/**
 * The end of a round's saved text that `streamed`, a live reply, has not shown; `undefined` when
 * the reply holds another round's text, or none.
 */
export function unshown(streamed: string, saved: string): string | undefined {
  if (streamed === "" || saved === "") return undefined;
  return streamed.endsWith(saved) ? "" : grown(streamed, saved);
}

/** The live reply (`assistant-<turn>`) that streams the round a text row (`segment-<turn>-<n>`) holds. */
export function replyOfRound(messageId: string): string | undefined {
  const turn = /^segment-(.+)-\d+$/u.exec(messageId)?.[1];
  return turn === undefined ? undefined : `assistant-${turn}`;
}

/**
 * Pairs each round's saved row with the live reply that streamed it. Rows and progress come by
 * separate ways, so either can be behind the other. Replies are named by their message id.
 */
export function trackRounds() {
  const seen = new Set<string>();
  /** The last running row read of a reply. */
  const joined = new Map<string, string>();
  /** Saved rounds of a reply whose last words progress may still bring, in order. */
  const late = new Map<string, string[]>();
  return {
    /**
     * The rows with the last round of a running turn as its live reply while no call follows it: it
     * may be the closing reply, which the ended turn saves under the reply's own name.
     */
    rows<T extends { readonly id: string; readonly kind: string; readonly tool?: string }>(
      transcript: readonly T[],
    ): readonly (T | (T & { readonly status: "running" }))[] {
      const at = transcript.findLastIndex((row) => replyOfRound(row.id) !== undefined);
      const last = transcript[at];
      const id = last === undefined ? undefined : replyOfRound(last.id);
      if (last === undefined || id === undefined || seen.has(last.id)) return transcript;
      // The user's own `!` command can come after any row.
      const isFollowed = transcript
        .slice(at + 1)
        .some((row) => row.id === id || (row.kind === "tool" && row.tool !== "shell"));
      if (isFollowed) return transcript;
      return transcript.with(at, { ...last, id, status: "running" });
    },
    /** A row was read: whether it is a round that takes over from `streamed`, its live reply. */
    takesOver(messageId: string, content: string, streamed: string): boolean {
      const reply = replyOfRound(messageId);
      if (reply === undefined || seen.has(messageId)) return false;
      seen.add(messageId);
      const rest = unshown(streamed, content);
      if (rest !== "" && content !== "") late.set(reply, [...(late.get(reply) ?? []), content]);
      return rest !== undefined;
    },
    /** Whether progress repeats a round already saved. It comes in order: past a round, that one is done. */
    isLate(reply: string, text: string): boolean {
      const rounds = late.get(reply);
      if (rounds === undefined) return false;
      const at = rounds.findIndex((content) => grown(text, content) !== undefined);
      late.set(reply, at === -1 ? [] : rounds.slice(grown(text, rounds[at] ?? "") ? at : at + 1));
      return at !== -1;
    },
    /** Whether a running row brings nothing new: read before, behind the reply, or of a saved round. */
    isStale(reply: string, text: string, shown: string): boolean {
      const again = joined.get(reply) === text;
      joined.set(reply, text);
      return (
        again ||
        (shown !== "" && grown(text, shown) !== undefined) ||
        (late.get(reply) ?? []).some((content) => grown(text, content) !== undefined)
      );
    },
    /** The turn has ended: its saved reply stands. */
    ended(reply: string): void {
      joined.delete(reply);
      late.delete(reply);
    },
  };
}
