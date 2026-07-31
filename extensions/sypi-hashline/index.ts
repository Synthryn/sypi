/**
 * sypi-hashline — the ONE edit tool. Content-hash-anchored edits: every line
 * has a stable 8-hex anchor (sha256 of the line, trailing whitespace ignored),
 * so edits address by anchor hash or exact line text with no line-number drift.
 * On a miss the tool returns nearest candidate anchors; every edit returns fresh
 * anchors for the touched region so follow-up edits need no re-read.
 */
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import {
  applyHashlineEdit,
  lineHash,
  listHashlineAnchors,
  type HashlineMutationInput,
} from "../../packages/coding-agent/src/core/tools/hashline.ts";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/toolcard.ts";

export { lineHash };

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("anchors"),
      Type.Literal("replace"),
      Type.Literal("insert"),
      Type.Literal("delete"),
    ],
    { description: "anchors: list line anchors · replace/insert/delete: apply an edit" },
  ),
  path: Type.String({ description: "File path (absolute or relative to cwd)" }),
  anchor: Type.Optional(
    Type.String({
      description:
        "Target line: its 8-hex anchor hash or the exact line text. " +
        'insert also accepts "@start" / "@end".',
    }),
  ),
  endAnchor: Type.Optional(
    Type.String({ description: "End of a multi-line region (replace/delete), inclusive" }),
  ),
  text: Type.Optional(Type.String({ description: "New content (replace/insert)" })),
  occurrence: Type.Optional(
    Type.Number({ description: "1-based pick when the anchor matches several lines" }),
  ),
});

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

const editCard = genericToolCard({
  target: (args) => strArg(args, "path") ?? "",
  summarize: (view, fg) => {
    if (view.isError) return fg("error", view.text.split("\n")[0]?.trim() || "error");
    const first = view.text
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim();
    return fg("success", first ?? "done");
  },
});

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    name: "edit",
    label: "Hashline Edit",
    description:
      "Edit files via content-hash line anchors. op:anchors lists `hash L# text` for a file; " +
      "op:replace/insert/delete apply edits addressed by anchor hash or exact line text. " +
      "Edits return fresh anchors for the touched region — no re-read needed.",
    parameters,
    ...toolCardRenderers("edit", editCard),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const path = isAbsolute(params.path) ? params.path : join(ctx.cwd, params.path);
      if (params.op === "anchors") {
        let raw: string;
        try {
          raw = readFileSync(path, "utf8");
        } catch {
          return fail(`cannot read ${path}`);
        }
        const result = listHashlineAnchors(raw, path);
        return { content: [{ type: "text", text: result.text }], details: result.details };
      }

      try {
        const input: HashlineMutationInput = {
          op: params.op,
          path,
          ...(params.anchor === undefined ? {} : { anchor: params.anchor }),
          ...(params.endAnchor === undefined ? {} : { endAnchor: params.endAnchor }),
          ...(params.text === undefined ? {} : { text: params.text }),
          ...(params.occurrence === undefined ? {} : { occurrence: params.occurrence }),
        };
        const result = await applyHashlineEdit(input, {
          cwd: ctx.cwd,
          ...(signal === undefined ? {} : { signal }),
        });
        return { content: [{ type: "text", text: result.text }], details: result.details };
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });
}
