import { isHyperlinkMetadataWithinBudget, isSafeHyperlinkUri } from "@sytui/core";
import type { CellFrame } from "@sytui/spec";

const ESC = 0x1b;
const BEL = 0x07;
const OSC = 0x5d;
const TEXT_ENCODER = new TextEncoder();

export interface FrameLinkIndex {
  readonly safeLinkIds: ReadonlySet<string>;
  readonly linkBytes: ReadonlyMap<string, Uint8Array>;
}

export function hasBoundedFrameLinks(frame: CellFrame): boolean {
  return isHyperlinkMetadataWithinBudget(frame.links);
}

export function indexFrameLinks(frame: CellFrame): FrameLinkIndex {
  const referencedLinkIds = new Set<string>();
  for (const span of frame.spans) {
    if (span.linkId !== null) referencedLinkIds.add(span.linkId);
  }
  const linkBytes = new Map<string, Uint8Array>();
  for (const link of frame.links) {
    if (referencedLinkIds.has(link.id) && isSafeHyperlinkUri(link.uri)) {
      linkBytes.set(link.id, linkBytesForUri(link.uri));
    }
  }
  return { safeLinkIds: new Set<string>(linkBytes.keys()), linkBytes };
}

function linkBytesForUri(uri: string): Uint8Array {
  return Uint8Array.from([ESC, OSC, ...TEXT_ENCODER.encode(`8;;${uri}`), BEL]);
}
