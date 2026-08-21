import { createElement, projectElement, type UIElement } from "@sytui/jsx";
import { renderScene } from "@sytui/core";

import {
  defaultEncoder,
  defaultWriter,
  encodeFrame,
  writeTransaction,
} from "./localization-encoding.ts";
import { evidenceFromArtifacts } from "./localization-evidence.ts";
import {
  CURSOR,
  type LocalizationPipelineOptions,
  type LocalizationPipelineResult,
  SCENE_REVISION,
  SESSION_GENERATION,
  VIEWPORT,
} from "./localization-types.ts";

export function executePipeline(options: LocalizationPipelineOptions): LocalizationPipelineResult {
  const authored = createAuthoredScene();
  const projected = projectElement(authored, {
    sessionGeneration: SESSION_GENERATION,
    revision: SCENE_REVISION,
    baseRevision: null,
    viewport: VIEWPORT,
  });
  if (!projected.ok) return pipelineFailure("scene", projected.error.code);

  const rendered = renderScene(projected.value, { viewport: VIEWPORT, cursor: CURSOR });
  if (!rendered.ok) return pipelineFailure("render", rendered.error.code);

  const encoded = encodeFrame(
    options.encoder ?? defaultEncoder,
    projected.value,
    rendered.value.frame,
  );
  if (!encoded.ok) return encoded;

  const written = writeTransaction(options.writer ?? defaultWriter, encoded.value);
  if (!written.ok) return written;

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      authored,
      scene: projected.value,
      render: rendered.value,
      frame: rendered.value.frame,
      transaction: encoded.value,
      receipt: written.value,
      evidence: evidenceFromArtifacts(
        projected.value,
        rendered.value,
        encoded.value,
        written.value,
      ),
      summary: Object.freeze({
        authoredKind: authored.kind,
        sceneRevision: projected.value.revision,
        frameId: rendered.value.frame.frameId,
        frameColumns: rendered.value.frame.columns,
        frameRows: rendered.value.frame.rows,
        encodedByteLength: encoded.value.bytes.length,
        acceptedByteOffset: written.value.acceptedByteOffset,
      }),
    }),
  });
}

function createAuthoredScene(): UIElement {
  return createElement("view", {
    id: "localization-root",
    label: "localization",
    style: {
      layout: {
        direction: "column",
        width: { kind: "cells", value: 60 },
        height: { kind: "cells", value: 8 },
        gap: 1,
        padding: 1,
        overflow: "clip",
      },
      paint: { foreground: "white", background: "black", emphasis: ["bold"] },
      interaction: { focusable: true, pointerEvents: "auto" },
    },
    semantics: { role: "application", name: "localization" },
    bindings: [
      {
        actionId: "open-command-palette",
        commandId: "open-command-palette",
        title: "open command palette",
        keyboardRoutes: [{ keys: ["Enter"] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ],
    children: [
      createElement("text", {
        text: "SyTUI localization",
        selectable: true,
        semantics: { role: "heading", name: "SyTUI localization" },
      }),
      createElement("input", {
        value: "search",
        placeholder: "type to search",
        semantics: { role: "textbox", name: "search" },
      }),
    ],
  });
}

function pipelineFailure(
  stage: "scene" | "render",
  error: string,
): Readonly<{ readonly ok: false; readonly stage: typeof stage; readonly error: string }> {
  return Object.freeze({ ok: false, stage, error });
}
