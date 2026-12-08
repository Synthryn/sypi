import type { AnnotateConfig } from "../../config/domains/annotate.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

/** What a note can be pinned to: a name for it and its lines, each with its number in the source when it has one. */
export interface Target {
  readonly where: string;
  readonly lines: readonly string[];
  readonly numbers: readonly (number | null)[];
}

export interface Note {
  readonly id: string;
  /** `where`, with the line range when the note is on part of the target. */
  readonly source: string;
  /** The lines the note is about. */
  readonly excerpt: readonly string[];
  readonly note: string;
}

/** The note editor: the target, what is typed, and why the last try was refused. */
export interface Editor {
  readonly sessionId: string;
  readonly target: Target;
  readonly range: string;
  readonly note: string;
  readonly problem: string | undefined;
}

type Notes = Readonly<Record<string, readonly Note[]>>;

export interface Annotations {
  readonly notes: Store<Notes>;
  readonly editor: Store<Editor | undefined>;
  add(sessionId: string, note: Omit<Note, "id">): void;
  remove(sessionId: string, id: string): void;
  /** Removes the notes with these ids; notes added since stay. */
  drop(sessionId: string, ids: readonly string[]): void;
  /** The text that goes with the prompt: empty when the session has no notes. */
  block(sessionId: string, ui: AnnotateConfig): string;
}

/** `[from, to]` (0-based, inclusive) for `2` or `2-4` over `count` lines; all of them when empty; undefined when it names no lines. */
export function parseRange(text: string, count: number): readonly [number, number] | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return count === 0 ? undefined : [0, count - 1];
  const match = /^(\d+)(?:\s*-\s*(\d+))?$/u.exec(trimmed);
  if (match === null) return undefined;
  const from = Number(match[1]);
  const to = Number(match[2] ?? match[1]);
  return from >= 1 && from <= to && to <= count ? [from - 1, to - 1] : undefined;
}

/** The name of lines `from` to `to` of the target: file and numbers when it has them, else the line positions. */
export function sourceOf(target: Target, from: number, to: number): string {
  const numbered = target.numbers.slice(from, to + 1).filter((n) => n !== null);
  const first = numbered[0];
  const last = numbered.at(-1);
  if (first !== undefined && last !== undefined) {
    return `${target.where}:${first === last ? String(first) : `${String(first)}-${String(last)}`}`;
  }
  return `${target.where} (line ${from === to ? String(from + 1) : `${String(from + 1)}-${String(to + 1)}`})`;
}

export function createAnnotations(): Annotations {
  const notes = createStore<Notes>({});
  let counter = 0;
  const of = (sessionId: string): readonly Note[] => notes.get()[sessionId] ?? [];
  return {
    notes,
    editor: createStore<Editor | undefined>(undefined),
    add(sessionId, note) {
      counter += 1;
      notes.set((all) => ({
        ...all,
        [sessionId]: [...of(sessionId), { ...note, id: `note-${counter}` }],
      }));
    },
    remove: (sessionId, id) =>
      notes.set((all) => ({
        ...all,
        [sessionId]: of(sessionId).filter((n) => n.id !== id),
      })),
    drop: (sessionId, ids) =>
      notes.set((all) => ({
        ...all,
        [sessionId]: of(sessionId).filter((n) => !ids.includes(n.id)),
      })),
    block(sessionId, ui) {
      const all = of(sessionId);
      if (all.length === 0) return "";
      const entries = all.map((n, index) => {
        const shown = n.excerpt.slice(0, ui.excerptLines).map((line) => `> ${line}`);
        const cut = n.excerpt.length - ui.excerptLines;
        return [
          fill(ui.blockSource, { n: index + 1, source: n.source }),
          ...shown,
          ...(cut > 0 ? [`> ${fill(ui.blockMore, { count: cut })}`] : []),
          fill(ui.blockNote, { note: n.note }),
        ].join("\n");
      });
      return [fill(ui.blockHeader, { count: all.length }), ...entries].join("\n\n");
    },
  };
}
