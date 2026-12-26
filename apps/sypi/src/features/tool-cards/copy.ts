import { useEffect } from "react";
import { useClipboard } from "@synthryn/sytui";
import type { ToastsConfig } from "../../config/domains/toasts.ts";
import { isRemote, useTerminalEnvironment } from "../environment/host.ts";
import { systemClipboard } from "./clipboard-tool.ts";

/** Where copied text goes when no terminal is running (unit tests); `undefined` uses the terminal's clipboard. */
export const copySink: { current: ((text: string) => void) | undefined } = { current: undefined };

/**
 * What became of a copy. `copied`: the system's own tool took it, or the terminal is known to take
 * writes. `tmux`: tmux holds it in its paste buffer. `sent`: the terminal was asked and does not
 * answer, so nobody knows. `failed`: nothing was written.
 */
export type CopyOutcome =
  | { readonly kind: "copied" | "sent" | "tmux" }
  | { readonly kind: "failed"; readonly reason: string };

/** Copies text; `then` hears what became of it. */
export type Copy = (text: string, then?: (outcome: CopyOutcome) => void) => void;

/** The sentence for an outcome, from the toast settings; empty where the person turned it off. */
export function copyMessage(
  outcome: CopyOutcome,
  text: Pick<ToastsConfig, "copied" | "copiedTmux" | "copyFailed" | "copySent">,
): string {
  if (outcome.kind === "failed") return text.copyFailed.replaceAll("{reason}", outcome.reason);
  if (text.copied === "") return "";
  return { copied: text.copied, tmux: text.copiedTmux, sent: text.copySent }[outcome.kind];
}

type CopyListener = (text: string, outcome: CopyOutcome) => void;
const listeners = new Set<CopyListener>();

/** Hears every copy the client makes (a toast says so); the returned function stops listening. */
export const copyObservers = {
  add(listener: CopyListener): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

/**
 * Writes the clipboard of the machine the person sits at. The system's tool is asked only when this
 * is that machine: not over SSH, and not inside a multiplexer, which may be attached from elsewhere.
 */
export async function writeClipboard(
  text: string,
  deps: {
    readonly terminal: Pick<ReturnType<typeof useClipboard>, "write">;
    readonly local: boolean;
    readonly tool?: (text: string) => Promise<boolean>;
  },
): Promise<CopyOutcome> {
  if (deps.local && (await (deps.tool ?? systemClipboard.current)(text))) return { kind: "copied" };
  const receipt = await deps.terminal.write(text, { target: "clipboard" });
  if (!receipt.ok) return { kind: "failed", reason: receipt.message };
  if (receipt.transport === "tmux-buffer") return { kind: "tmux" };
  // Older SyTUI versions only ever answer `unconfirmed`.
  const acceptance: string = receipt.acceptance;
  return { kind: acceptance === "expected" ? "copied" : "sent" };
}

/** Copies text to the person's clipboard; a tree outside a SyTUI app copies nowhere. */
export function useCopy(): Copy {
  const environment = useTerminalEnvironment();
  let clipboard: ReturnType<typeof useClipboard> | undefined;
  try {
    clipboard = useClipboard();
  } catch {
    clipboard = undefined; // no running SyTUI app
  }
  return (text, then) => {
    const settle = (outcome: CopyOutcome): void => {
      then?.(outcome);
      for (const listener of listeners) listener(text, outcome);
    };
    if (copySink.current !== undefined) {
      copySink.current(text);
      return settle({ kind: "copied" });
    }
    if (clipboard === undefined)
      return settle({ kind: "failed", reason: "no terminal is running" });
    const local = !isRemote(environment) && environment.multiplexer.value === null;
    const written = writeClipboard(text, { terminal: clipboard, local }).catch(
      (error: unknown): CopyOutcome => ({
        kind: "failed",
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
    void written.then(settle);
  };
}

/** Hands the terminal's clipboard writer, which only a drawn component can reach, to code outside the tree. */
export function CopyBridge({ sink }: { readonly sink: { current: Copy } }): null {
  const copy = useCopy();
  useEffect(() => {
    sink.current = copy;
  });
  return null;
}

/** Where a clipboard read is answered in unit tests; `undefined` asks the terminal. */
export const readSink: {
  current: ((target: "clipboard" | "primary") => Promise<ClipboardText>) | undefined;
} = { current: undefined };

export type ClipboardText =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string };

/** Reads text from the terminal's clipboard or primary selection (OSC 5522; the terminal may ask the person). */
export function useClipboardText(): (target: "clipboard" | "primary") => Promise<ClipboardText> {
  let clipboard: ReturnType<typeof useClipboard> | undefined;
  try {
    clipboard = useClipboard();
  } catch {
    clipboard = undefined; // no running SyTUI app
  }
  return async (target) => {
    if (readSink.current !== undefined) return readSink.current(target);
    if (clipboard === undefined) return { ok: false, reason: "no terminal is running" };
    const receipt = await clipboard.read({ mimeTypes: ["text/plain"], target });
    if (!receipt.ok) return { ok: false, reason: receipt.message };
    const item = receipt.items.find(({ mime }) => mime.startsWith("text/"));
    return item === undefined
      ? { ok: false, reason: "it holds no text" }
      : { ok: true, text: new TextDecoder().decode(item.bytes) };
  };
}
