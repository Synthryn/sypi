import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { messageActionsFeature } from "../../../../../apps/sypi/src/features/message-actions/index.tsx";
import { mountFeature } from "../testing.tsx";
import {
  annotateFeature,
  createAnnotations,
} from "../../../../../apps/sypi/src/features/annotate/index.tsx";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { createContextMenuFeature } from "../../../../../apps/sypi/src/features/context-menu/index.tsx";
import type { PinStorage } from "../../../../../apps/sypi/src/features/context-menu/pins.ts";
import { afterAll } from "vitest";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** What the stand-in actions of a test heard: `name -> arguments`. */
export type Calls = Record<string, string[]>;

let uninstall: (() => void) | undefined;
let pinStorage: PinStorage | undefined;
let unmount: (() => Promise<void>) | undefined;

const everything: Feature = {
  id: "everything",
  install(context) {
    const undo = [
      transcriptFeature,
      toolCards,
      createContextMenuFeature(pinStorage === undefined ? {} : { pins: pinStorage }),
      messageActionsFeature,
      annotateFeature(createAnnotations()),
    ].map((feature) => feature.install(context));
    uninstall = () => {
      for (const step of undo.toReversed()) step();
    };
    return uninstall;
  },
};

export async function unmountMenu(): Promise<void> {
  copySink.current = undefined;
  uninstall?.();
  uninstall = undefined;
  await unmount?.();
  unmount = undefined;
}

export function workspaceWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-menu-"));
  temporaryRoots.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

export async function mountMenu(
  options: {
    readonly settings?: Record<string, Record<string, unknown>>;
    readonly workspace?: string;
    readonly rows?: number;
    readonly columns?: number;
    /** Actions to leave out (a runtime without forking). */
    readonly without?: readonly string[];
    /** Where pins are kept; omitted keeps them in memory. */
    readonly pins?: PinStorage;
  } = {},
) {
  pinStorage = options.pins;
  const calls: Calls = {};
  const copied: string[] = [];
  copySink.current = (text) => void copied.push(text);
  const m = await mountFeature(
    everything,
    ["transcript", "palette", "composer.attachments.annotate"],
    {
      columns: options.columns ?? 100,
      rows: options.rows ?? 40,
      settings: {
        ...options.settings,
        progress: { reduceMotion: true, ...options.settings?.["progress"] },
      },
      before({ actions }) {
        for (const id of [
          "session.send",
          "session.fork",
          "composer.focus",
          "composer.shell",
          "panes.nvim.open",
          "toast.show",
          "originals.open",
        ]) {
          if (options.without?.includes(id) === true) continue;
          actions.register({
            id,
            title: id,
            palette: false,
            run(argument) {
              (calls[id] ??= []).push(argument ?? "");
            },
          });
        }
      },
    },
  );
  unmount = () => m.view.unmount();
  m.client.switchSession("s1");
  if (options.workspace !== undefined) {
    m.app.set((state) => ({
      ...state,
      runtime: { profile: "Default", workspace: options.workspace ?? "" },
    }));
  }
  let seq = 0;
  const say = (messageId: string, role: "user" | "assistant", text: string) =>
    m.emit(
      { sessionId: "s1", seq: ++seq, type: "message.started", messageId, role },
      {
        sessionId: "s1",
        seq: ++seq,
        type: "block.delta",
        messageId,
        blockId: `${messageId}-b`,
        text,
      },
    );
  return { ...m, calls, copied, say, nextSeq: () => ++seq };
}

export function toolCall(
  m: Awaited<ReturnType<typeof mountMenu>>,
  call: {
    readonly id: string;
    readonly name: string;
    readonly input: string;
    readonly output: string;
    readonly original?: boolean;
  },
): void {
  m.emit(
    {
      type: "toolcall.started",
      sessionId: "s1",
      seq: m.nextSeq(),
      messageId: "assistant-1",
      toolCallId: call.id,
      name: call.name,
      input: call.input,
    },
    {
      type: "toolcall.output",
      sessionId: "s1",
      seq: m.nextSeq(),
      toolCallId: call.id,
      text: call.output,
    },
    {
      type: "toolcall.finished",
      sessionId: "s1",
      seq: m.nextSeq(),
      toolCallId: call.id,
      ok: true,
      ...(call.original === true ? { original: { submissionId: "sub", effectId: "eff" } } : {}),
    },
  );
}
