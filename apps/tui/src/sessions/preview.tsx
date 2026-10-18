/** @jsxImportSource sytui */

import { createAppSource } from "sytui";
import { Button, Panel, Stack, Text } from "sytui/ui";
import { allocateNodeId } from "../presentation/node-id.ts";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";

export interface AdmissionPreviewSelection {
  readonly profileId: string;
  readonly sessionId: string;
  readonly generation: string;
  readonly connection: "connected" | "disconnected";
  readonly submissionId: string;
}

export function createAdmissionPreview(
  initialSelection: AdmissionPreviewSelection | undefined,
  initialPeer: Pick<RemoteProfilePeer, "getAdmissionMetadata"> | undefined,
) {
  const previewNodeId = allocateNodeId();
  const closeNodeId = allocateNodeId();
  let selection = initialSelection && { ...initialSelection };
  let peer = initialPeer;
  let revision = 0;
  let disposed = false;
  let message = "Preview selected admission metadata";
  const source = createAppSource({
    initialState: null,
    render: (_state, renderContext) => {
      const columns = renderContext?.viewport.columns ?? 80;
      const rows = renderContext?.viewport.rows ?? 24;
      const compact = columns < 80 || rows < 24;
      const tiny = rows < 10;
      return (
        <Panel>
          <Stack direction="column" gap={compact ? 0 : 1}>
            <Text text="Admission preview" />
            <Text text={tiny ? "Resize to at least 60×18 to view this metadata." : message} />
            {!tiny ? (
              <>
                <Text text="Current record only; not live status, resumability, all-turn completion or page-cut metadata." />
                <Stack direction={compact ? "column" : "row"} gap={compact ? 0 : 1}>
                  <Button id={previewNodeId} label="Preview" commandId="session.admission.preview">
                    Preview
                  </Button>
                  <Button
                    id={closeNodeId}
                    label="Close"
                    commandId="session.admission.preview.close"
                  >
                    Close
                  </Button>
                </Stack>
              </>
            ) : (
              <Button id={closeNodeId} label="Close" commandId="session.admission.preview.close">
                Close
              </Button>
            )}
          </Stack>
        </Panel>
      );
    },
  });

  function reset(text: string): void {
    revision++;
    message = text;
    if (!disposed) source.invalidate();
  }

  return {
    source,
    previewNodeId,
    closeNodeId,
    update(next: AdmissionPreviewSelection | undefined, nextPeer: typeof initialPeer): void {
      if (disposed) return;
      selection = next && { ...next };
      peer = nextPeer;
      reset("Preview selected admission metadata");
    },
    async preview(): Promise<void> {
      if (disposed) return;
      reset("Admission metadata unavailable");
      const target = selection;
      const reader = peer;
      const pendingRevision = revision;
      if (
        !target ||
        target.connection !== "connected" ||
        !target.profileId ||
        !target.sessionId ||
        !target.generation ||
        !target.submissionId ||
        !reader?.getAdmissionMetadata
      )
        return;
      message = "Reading selected admission metadata";
      source.invalidate();
      try {
        const result = await reader.getAdmissionMetadata(target.submissionId);
        if (disposed || pendingRevision !== revision) return;
        const sequence = result["admissionSequence"];
        const completion = result["completion"];
        if (
          result["status"] === "available" &&
          result["timing"] === "current-record" &&
          result["submissionId"] === target.submissionId &&
          typeof sequence === "string" &&
          sequence.length <= 128 &&
          /^[1-9][0-9]*$/.test(sequence) &&
          (completion === "unavailable" ||
            ((completion === "completed" || completion === "incomplete") &&
              result["profileId"] === target.profileId))
        ) {
          message = `Current-record admission sequence: ${sequence} · Completion marker: ${completion === "unavailable" ? "unknown" : completion}`;
        } else message = "Admission metadata unavailable";
      } catch {
        if (disposed || pendingRevision !== revision) return;
        message = "Admission metadata unavailable";
      }
      source.invalidate();
    },
    close(): void {
      if (!disposed) reset("Admission preview closed");
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      revision++;
      source.dispose();
    },
  };
}
