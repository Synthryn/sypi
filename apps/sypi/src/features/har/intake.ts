import { isAbsolute, basename, relative, sep } from "node:path";
import type { SypiConfig } from "../../config/schema.ts";
import type { Store } from "../../state/create-store.ts";
import { absolutePath, droppedImagePaths } from "../images/media.ts";
import { createDrafts, pasteOutcome, type Drafts, type PasteOutcome } from "../images/intake.ts";
import { fill } from "../../text/template.ts";

/** A HAR capture waiting to go with the next prompt of a session. */
export interface HarAttachment {
  readonly id: string;
  /** The workspace-relative path the runtime reads it from. */
  readonly path: string;
  readonly name: string;
}

export interface HarIntake {
  readonly drafts: Store<Drafts<HarAttachment>>;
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
  const { drafts, key, of, add, remove, clear, move } = createDrafts<HarAttachment>();
  let counter = 0;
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
        if (inside === "" || inside.split(sep)[0] === ".." || isAbsolute(inside)) {
          failures.push(fill(t.outside, { path }));
        } else if (of(sessionId).length >= t.maxPerPrompt) {
          failures.push(fill(t.tooMany, { count: t.maxPerPrompt }));
          break;
        } else if (!of(sessionId).some((draft) => draft.path === inside)) {
          counter += 1;
          add(sessionId, { id: `har-${counter}`, path: inside, name: basename(inside) });
          attached += 1;
        }
      }
      return Promise.resolve(pasteOutcome(key(sessionId), pasted, attached, failures));
    },
    remove,
    clear,
    move,
  };
}
