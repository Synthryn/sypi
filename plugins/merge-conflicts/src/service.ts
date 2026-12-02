import {
  describe,
  hasText,
  markResolved,
  operation,
  unmerged,
  type Operation,
  type Unmerged,
} from "./git.ts";
import { hasMarkers, plain, type Hunk } from "./markers.ts";
import { load, parsed, plan, type Loaded, type Resolution } from "./resolve.ts";

/** One conflicted file as the panel and the model's list see it. */
export interface FileInfo {
  readonly path: string;
  /** In words: both modified, deleted by us, ... */
  readonly state: string;
  readonly hunks: number;
  /** Why hunks cannot be resolved here, or what to do next; empty when there is nothing to add. */
  readonly note: string;
  /** Conflict blocks can be taken, edited and staged here. */
  readonly text: boolean;
}
export interface Listing {
  readonly operation: Operation;
  readonly files: readonly FileInfo[];
}
export interface ShownHunk {
  readonly hunk: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly oursLabel: string;
  readonly theirsLabel: string;
  readonly baseLabel: string;
  readonly ours: string;
  readonly theirs: string;
  readonly base: string | undefined;
  readonly before: string;
  readonly after: string;
}
export interface Shown {
  readonly path: string;
  /** Changes whenever the file does; resolve with it to refuse a file that moved since it was shown. */
  readonly digest: string;
  readonly crlf: boolean;
  readonly hunks: readonly ShownHunk[];
  /** Conflicts after the last one shown were left out to fit one answer. */
  readonly truncated: boolean;
  readonly total: number;
}
/** One conflict block of the workspace, numbered across all conflicted files in listing order. */
export interface Block {
  readonly n: number;
  readonly path: string;
  readonly hunk: Hunk;
  readonly lines: readonly string[];
  /** The file's digest when read; `resolve` refuses a file that moved since. */
  readonly digest: string;
}
/** Writes one workspace file once the person approves it; throws when they do not. */
export type Write = (
  occurrenceId: string,
  effect: {
    kind: "workspace.write";
    path: string;
    expectedDigest: string;
    oldText: string;
    newText: string;
  },
  remainingMs: number,
) => Promise<void>;

const SIDE_CHARS = 4000;
const ANSWER_CHARS = 44_000;
const cut = (lines: readonly string[]): string => {
  const text = lines.map(plain).join("\n");
  return text.length > SIDE_CHARS ? `${text.slice(0, SIDE_CHARS)}\n… (cut)` : text;
};

/** The conflicted files of the workspace and the only ways this package changes them. */
export class Conflicts {
  constructor(
    private readonly workspace: string,
    private readonly write: Write,
  ) {}

  async list(): Promise<Listing> {
    const [found, now] = await Promise.all([unmerged(this.workspace), operation(this.workspace)]);
    return { operation: now, files: found.map((entry) => this.info(entry)) };
  }
  private info(entry: Unmerged): FileInfo {
    const state = describe(entry.code);
    if (!hasText(entry.code))
      return {
        path: entry.path,
        state,
        hunks: 0,
        text: false,
        note: "A delete or an add git cannot merge: keep the file with git add or remove it with git rm.",
      };
    try {
      const { hunks } = parsed(load(this.workspace, entry.path));
      const note = hunks.length === 0 ? "No markers left: mark it resolved." : "";
      return { path: entry.path, state, hunks: hunks.length, text: true, note };
    } catch (error) {
      return {
        path: entry.path,
        state,
        hunks: 0,
        text: false,
        note: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Only a file git lists as conflicted with markers in it can be read or changed here. */
  private async open(path: string): Promise<Loaded> {
    const entry = (await unmerged(this.workspace)).find((item) => item.path === path);
    if (!entry) throw new Error(`${path}: not a conflicted file. Run conflicts_list.`);
    if (!hasText(entry.code))
      throw new Error(
        `${path}: ${describe(entry.code)}; keep it with git add or remove it with git rm.`,
      );
    return load(this.workspace, path);
  }

  /** Every conflict block of every text file git lists as conflicted; files whose markers cannot be read are left out. */
  async blocks(): Promise<Block[]> {
    const out: Block[] = [];
    for (const entry of await unmerged(this.workspace)) {
      if (!hasText(entry.code)) continue;
      try {
        const file = load(this.workspace, entry.path);
        const { lines, hunks } = parsed(file);
        for (const hunk of hunks)
          out.push({ n: out.length + 1, path: entry.path, hunk, lines, digest: file.digest });
      } catch {
        // list shows why such a file cannot be resolved here.
      }
    }
    return out;
  }

  /** `only` (1-based) keeps just that conflict, so a long file can be paged one at a time. */
  async show(path: string, context: number, only?: number): Promise<Shown> {
    const file = await this.open(path);
    const { lines, hunks, crlf } = parsed(file);
    const shown: ShownHunk[] = [];
    let size = 0;
    for (const hunk of hunks.filter((item) => only === undefined || item.number === only)) {
      const entry: ShownHunk = {
        hunk: hunk.number,
        startLine: hunk.from + 1,
        endLine: hunk.to + 1,
        oursLabel: hunk.oursLabel,
        theirsLabel: hunk.theirsLabel,
        baseLabel: hunk.baseLabel,
        ours: cut(hunk.ours),
        theirs: cut(hunk.theirs),
        base: hunk.base && cut(hunk.base),
        before: cut(lines.slice(Math.max(0, hunk.from - context), hunk.from)),
        after: cut(lines.slice(hunk.to + 1, hunk.to + 1 + context)),
      };
      size += JSON.stringify(entry).length;
      if (size > ANSWER_CHARS && shown.length > 0) break;
      shown.push(entry);
    }
    return {
      path,
      digest: file.digest,
      crlf,
      hunks: shown,
      truncated: only === undefined && shown.length < hunks.length,
      total: hunks.length,
    };
  }

  /** One approved write for all `picks`; returns how many conflicts are left in the file. */
  async resolve(
    occurrenceId: string,
    path: string,
    picks: readonly Resolution[],
    options: { allowMarkers: boolean; digest?: string; remainingMs: number },
  ) {
    const file = await this.open(path);
    if (options.digest !== undefined && options.digest !== file.digest)
      throw new Error(
        `${path}: the file changed since conflicts_show. Show it again. Nothing was written.`,
      );
    const { oldText, newText, remaining, applied } = plan(file, picks, options.allowMarkers);
    await this.write(
      occurrenceId,
      { kind: "workspace.write", path: file.path, expectedDigest: file.digest, oldText, newText },
      options.remainingMs,
    );
    return { applied, remaining };
  }

  /** `git add`: refused while the file has markers; the person's press is the approval. */
  async stage(path: string): Promise<void> {
    const file = await this.open(path);
    if (hasMarkers(file.text))
      throw new Error(`${path}: still has conflict markers; resolve them first.`);
    await markResolved(this.workspace, file.path);
  }
}
