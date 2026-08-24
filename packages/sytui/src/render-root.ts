import type { InputInteractionArtifactSnapshot } from "@sytui/host-node";
import type * as PublicTypes from "./public-types.ts";
import { synchronizeBoundInputFocus, validateInputBindings } from "./input-binding.ts";
import type { SytuiInputAttachmentManager } from "./input-attachment.ts";
import type { SytuiRenderRoot } from "./facade-types.ts";

export function createApplicationRenderRoot(
  canonicalRenderRoot: SytuiRenderRoot,
  inputAttachmentManager: SytuiInputAttachmentManager,
  configuredKeymap: PublicTypes.SytuiCompiledKeymap | null,
  focusedNodeId: () => bigint | null,
  recordArtifacts: (artifacts: InputInteractionArtifactSnapshot | null) => void,
): SytuiRenderRoot {
  return (root, context) => {
    const attachedRoot = inputAttachmentManager.discover(root);
    const renderedOutput = canonicalRenderRoot(attachedRoot, context);
    const artifacts = mergeApplicationKeymap(renderedOutput.artifacts ?? null, configuredKeymap);
    const inputBindings = inputAttachmentManager.bindings();
    validateInputBindings(inputBindings, artifacts);
    return Object.freeze({
      ...renderedOutput,
      onCommit: (): void => {
        recordArtifacts(artifacts);
        if (artifacts !== null && inputBindings.length > 0) {
          synchronizeBoundInputFocus(inputBindings, artifacts, focusedNodeId());
        }
        renderedOutput.onCommit?.();
      },
    });
  };
}

function mergeApplicationKeymap(
  artifacts: InputInteractionArtifactSnapshot | null,
  keymap: PublicTypes.SytuiCompiledKeymap | null,
): InputInteractionArtifactSnapshot | null {
  if (artifacts === null || keymap === null || keymap.commands.length === 0) return artifacts;
  return Object.freeze({
    ...artifacts,
    bindings: Object.freeze([...keymap.commands, ...artifacts.bindings]),
  });
}
