import { readFileSync } from "node:fs";
import { parseAnsi, dotsOf, type Cell } from "./ansi.ts";
import { decodeIndexed, type Indexed } from "./png.ts";

/** The built-in artwork: the drawing for graphics terminals and the braille summit for cells. */
export interface Mountain {
  readonly drawing: Indexed;
  readonly dots: Indexed;
  /** The summit as the cells it is drawn in. */
  readonly cells: Cell[][];
}

let loaded: Promise<Mountain> | undefined;

/** Reads the built-in artwork on first use, so a start that never shows the landing never pays for it. */
export function loadMountain(): Promise<Mountain> {
  loaded ??= Promise.all([import("./mountain-data.ts"), import("./summit-data.ts")]).then(
    ([drawing, summit]) => {
      const cells = parseAnsi(summit.SUMMIT_ANSI);
      return {
        drawing: decodeIndexed(Buffer.from(drawing.MOUNTAIN_PNG, "base64")),
        dots: dotsOf(cells),
        cells,
      };
    },
  );
  return loaded;
}

/** What `hero.file` holds: a picture (kept as it is) or text art (read as cells). */
export type UserArt =
  | { readonly kind: "image"; readonly mimeType: "image/png" | "image/jpeg"; readonly data: string }
  | { readonly kind: "cells"; readonly cells: Cell[][] };

const PICTURES: Readonly<Record<string, "image/png" | "image/jpeg">> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

/** Reads the artwork the user pointed at; the reason it cannot be used when it cannot. */
export function loadUserArt(path: string): UserArt | { readonly error: string } {
  try {
    const mimeType = PICTURES[/\.[^./\\]+$/u.exec(path.toLowerCase())?.[0] ?? ""];
    if (mimeType !== undefined) {
      return { kind: "image", mimeType, data: readFileSync(path).toString("base64") };
    }
    return { kind: "cells", cells: parseAnsi(readFileSync(path, "utf8")) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
