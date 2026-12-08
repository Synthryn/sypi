import { isAbsolute, basename, relative } from "node:path";
import type { SypiConfig } from "../../config/schema.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { absolutePath, droppedImagePaths } from "../images/media.ts";
import { type PasteOutcome } from "../images/intake.ts";
import { fill } from "../../text/template.ts";

/** A HAR capture waiting to go with the next prompt of a session. */
export interface HarAttachment {
  readonly id: string;
  /** The workspace-relative path the runtime reads it from. */
  readonly path: string;
  readonly name: string;
}

type Drafts = Readonly<Record<string, readonly HarAttachment[]>>;

export interface HarIntake {
  readonly drafts: Store<Drafts>;
  /**
   * A paste into the composer. `undefined` when it is not a list of `.har` paths (the caller keeps it
   * as text); otherwise resolves once they are attached or refused.
   */
  paste(sessionId: string, workspace: string, pasted: string): Promise<PasteOutcome> | undefined;
  remove(sessionId: string, id: string): void;
  clear(sessionId: string): void;
  /** Hands the drafts of `from` to `to` (the stand-in session gives them to the opened one). */
  move(from: string, to: string): void;
}

const HAR_EXTENSION: ReadonlySet<string> = new Set(["har"]);

export function createHarIntake(deps: { readonly config: Store<SypiConfig> }): HarIntake {
  const drafts = createStore<Drafts>({});
  let counter = 0;
  // A render still on the stand-in session keeps naming it after the drafts moved on.
  const moved = new Map<string, string>();
  const key = (sessionId: string): string => moved.get(sessionId) ?? sessionId;
  const of = (sessionId: string): readonly HarAttachment[] => drafts.get()[key(sessionId)] ?? [];
  return {
    drafts,
    paste(sessionId, workspace, pasted) {
      const t = deps.config.get().har;
      if (!t.attachOnPaste) return undefined;
      const paths = droppedImagePaths(pasted, HAR_EXTENSION);
      if (paths === undefined) return undefined;
      const failures: string[] = [];
      let attached = 0;
      for (const path of paths) {
        const inside = relative(workspace, absolutePath(path, workspace));
        if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
          failures.push(fill(t.outside, { path }));
        } else if (of(sessionId).length >= t.maxPerPrompt) {
          failures.push(fill(t.tooMany, { count: t.maxPerPrompt }));
          break;
        } else if (!of(sessionId).some((draft) => draft.path === inside)) {
          counter += 1;
          const draft = { id: `har-${counter}`, path: inside, name: basename(inside) };
          drafts.set((all) => ({ ...all, [key(sessionId)]: [...of(sessionId), draft] }));
          attached += 1;
        }
      }
      const outcome: PasteOutcome = {
        session: key(sessionId),
        // Only a paste that attached everything leaves the draft; a refused path stays as the text typed.
        ...(failures.length === 0 && attached > 0 ? { strip: pasted } : {}),
        ...(failures.length === 0 ? {} : { notice: failures.join(" ") }),
      };
      return Promise.resolve(outcome);
    },
    remove: (sessionId, id) =>
      drafts.set((all) => ({ ...all, [key(sessionId)]: of(sessionId).filter((h) => h.id !== id) })),
    clear: (sessionId) => drafts.set(({ [key(sessionId)]: _gone, ...rest }) => rest),
    move(from, to) {
      if (from === to) return;
      moved.set(from, to);
      drafts.set(({ [from]: carried = [], ...rest }) =>
        carried.length === 0 ? rest : { ...rest, [to]: [...(rest[to] ?? []), ...carried] },
      );
    },
  };
}
