import type { Component, Container } from "@synthryn/sypi-tui";
import { TranscriptComponent, type TranscriptOutcome } from "./components/transcript.ts";

/** Interface for components that can be expanded/collapsed */
export interface Expandable {
  setExpanded(expanded: boolean): void;
}

export function isExpandable(obj: unknown): obj is Expandable {
  return (
    typeof obj === "object" &&
    obj !== null &&
    "setExpanded" in obj &&
    typeof obj.setExpanded === "function"
  );
}

export function appendTranscriptLive(container: Container, component: Component): void {
  if (container instanceof TranscriptComponent) {
    container.appendLive(component);
    return;
  }
  container.addChild(component);
}

export function finalizeTranscript(
  container: Container,
  component: Component,
  outcome: TranscriptOutcome,
): void {
  if (container instanceof TranscriptComponent) container.finalize(component, outcome);
}

export function completeTranscriptLateResult(
  container: Container,
  component: Component,
  outcome: TranscriptOutcome,
): void {
  if (container instanceof TranscriptComponent) container.completeLateResult(component, outcome);
}

export function interruptTranscriptLive(container: Container): void {
  if (container instanceof TranscriptComponent) container.interruptLive();
}

export function appendTranscriptLateResult(
  container: Container,
  streaming: Component | undefined,
  component: Component,
): void {
  if (container instanceof TranscriptComponent) {
    container.appendLateResult(component);
    return;
  }
  if (streaming) {
    const streamingIndex = container.children.indexOf(streaming);
    if (streamingIndex >= 0) {
      container.children.splice(streamingIndex, 0, component);
      return;
    }
  }
  container.addChild(component);
}

export function appendTranscriptAfter(
  container: Container,
  anchor: Component,
  component: Component,
): void {
  if (container instanceof TranscriptComponent) {
    container.appendAfter(anchor, component);
    return;
  }
  const index = container.children.indexOf(anchor);
  if (index < 0) {
    container.addChild(component);
    return;
  }
  container.children.splice(index + 1, 0, component);
}
