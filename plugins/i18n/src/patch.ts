/** What `workspace.write` takes in one call: the file's whole text is at most this many bytes. */
export const MAX_WRITE = 24 * 1024;

export interface Patch {
  /** Text that occurs once in the file; undefined for a file to create, whose `newText` is all of it. */
  readonly oldText: string | undefined;
  readonly newText: string;
}

const lowSurrogate = (text: string, at: number) => {
  const unit = text.charCodeAt(at);
  return unit >= 0xdc00 && unit <= 0xdfff;
};

/**
 * The smallest change that turns `before` into `after`: the part that differs, widened with context
 * until it occurs only once in `before` (a write replaces "the one place" the text occurs).
 */
export function patchOf(before: string, after: string): Patch | undefined {
  if (before === after) return undefined;
  if (before === "") return { oldText: undefined, newText: after };
  const most = Math.min(before.length, after.length);
  let head = 0;
  while (head < most && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < most - head && before[before.length - 1 - tail] === after[after.length - 1 - tail])
    tail++;
  for (let pad = 0; ; pad = pad === 0 ? 24 : pad * 2) {
    let lo = Math.max(0, head - pad);
    let hi = Math.min(before.length, before.length - tail + pad);
    if (lo > 0 && lowSurrogate(before, lo)) lo--;
    if (hi < before.length && lowSurrogate(before, hi)) hi++;
    const oldText = before.slice(lo, hi);
    const whole = lo === 0 && hi === before.length;
    if (whole || (oldText !== "" && before.indexOf(oldText) === before.lastIndexOf(oldText)))
      return { oldText, newText: after.slice(lo, after.length - (before.length - hi)) };
  }
}
