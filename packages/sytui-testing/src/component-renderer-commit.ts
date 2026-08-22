import {
  createInputInteractionArtifactSnapshot,
  type InputInteractionArtifactSnapshot,
} from "@sytui/host-node";
import type {
  InputCursorSelection,
  StyleEnvironment,
  StyleTheme,
  UnicodeProfileId,
} from "@sytui/core";
import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import type { ContractResult } from "@sytui/spec";

import type { ComponentTestViewport } from "./component-renderer-types.ts";

export interface ComponentRenderRequest {
  readonly element: UIElement;
  readonly baseRevision: bigint | null;
  readonly focusedNodeId: bigint | null | undefined;
  readonly inputSelection: InputCursorSelection | null | undefined;
  readonly revision: bigint;
  readonly sessionGeneration: bigint;
  readonly styleEnvironment: StyleEnvironment | undefined;
  readonly theme: StyleTheme | undefined;
  readonly themeProfileHash: string | undefined;
  readonly unicodeProfile: UnicodeProfileId | undefined;
  readonly viewport: ComponentTestViewport;
}

export interface PreparedComponentRender {
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly rendered: RenderedElement;
}

/** Render a component once and prepare the complete interaction publication. */
export function prepareComponentRender(
  request: ComponentRenderRequest,
): ContractResult<PreparedComponentRender> {
  const rendered = renderElement(request.element, {
    baseRevision: request.baseRevision,
    focusedNodeId: request.focusedNodeId,
    inputSelection: request.inputSelection,
    revision: request.revision,
    sessionGeneration: request.sessionGeneration,
    styleEnvironment: request.styleEnvironment,
    theme: request.theme,
    themeProfileHash: request.themeProfileHash,
    unicodeProfile: request.unicodeProfile,
    viewport: request.viewport,
  });
  if (!rendered.ok) return rendered;
  return {
    ok: true,
    value: Object.freeze({
      artifacts: createInputInteractionArtifactSnapshot(rendered.value.result),
      rendered: rendered.value,
    }),
  };
}
