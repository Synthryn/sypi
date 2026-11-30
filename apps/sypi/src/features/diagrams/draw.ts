import type { DiagramsConfig } from "../../config/domains/diagrams.ts";
import type { Theme } from "../../theme/tokens.ts";
import type { ImageData } from "../images/media.ts";
import { RenderProblem } from "./engine/engines.ts";
import { palette } from "./engine/palette.ts";
import { render, type Kind } from "./engine/render.ts";

export type Drawn =
  | { readonly ok: true; readonly image: ImageData; readonly type: string }
  | { readonly ok: false; readonly reason: string };

/**
 * The picture of one diagram block, drawn into (or read back from) the render cache. This module
 * and the renderer behind it load only when a diagram block first appears in a reply.
 */
export async function drawDiagram(
  kind: Kind,
  source: string,
  config: DiagramsConfig,
  theme: Theme,
  cache: string,
  signal: AbortSignal,
): Promise<Drawn> {
  try {
    const done = await render({ source, kind }, config, palette(theme), cache, signal);
    return {
      ok: true,
      type: done.type,
      image: {
        name: `${done.type} diagram`,
        mimeType: "image/png",
        data: Buffer.from(done.bytes).toString("base64"),
        bytes: done.bytes.length,
        width: done.width,
        height: done.height,
      },
    };
  } catch (error) {
    // Bad source, a missing program or a stopped render: the block stays code with the reason.
    return {
      ok: false,
      reason: error instanceof RenderProblem ? error.message : String(error),
    };
  }
}
