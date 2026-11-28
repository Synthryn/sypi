import { setTimeout as sleep } from "node:timers/promises";
import type { PluginDone, PluginFailure } from "../../runtime/plugin-outcomes.ts";
import { selectDraft } from "../../state/selectors.ts";
import { commandActionId } from "../plugin-views/commands.ts";
import { PANES_NVIM } from "../panes/model.ts";
import { setPluginProviders } from "../plugin-views/roles.ts";
import { mountFeature } from "../testing.tsx";
import { copySink } from "../tool-cards/copy.ts";
import { CHANGES_REVIEW_OPEN, changesReviewFeature } from "./index.tsx";

/** Two hunks in one file, as a unified diff. */
export const TWO_HUNKS = [
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -10,3 +10,3 @@",
  " keep one",
  "-old alpha",
  "+new alpha",
  " keep two",
  "@@ -40,2 +40,3 @@",
  " tail",
  "+added beta",
  " end",
].join("\n");

let seq = 100;
export const edit = (id: string, input: object) => [
  {
    type: "toolcall.started" as const,
    sessionId: "s1",
    seq: ++seq,
    messageId: "m1",
    toolCallId: id,
    name: "edit",
    input: JSON.stringify(input),
  },
  { type: "toolcall.finished" as const, sessionId: "s1", seq: ++seq, toolCallId: id, ok: true },
];

export interface Fakes {
  readonly reverts: string[];
  readonly editors: string[];
  readonly copied: string[];
  readonly failures: ((failure: PluginFailure) => void)[];
  readonly done: ((done: PluginDone) => void)[];
}

/** The page over a session that has made the edits given; `withRevert` says whether the revert package is installed. */
export async function mountReview(
  edits: readonly (readonly [string, object])[],
  options: {
    readonly settings?: Record<string, Record<string, unknown>>;
    readonly withRevert?: boolean;
    readonly columns?: number;
    readonly rows?: number;
  } = {},
) {
  const fakes: Fakes = { reverts: [], editors: [], copied: [], failures: [], done: [] };
  copySink.current = (text) => void fakes.copied.push(text);
  const m = await mountFeature(
    changesReviewFeature({
      control: {
        onPluginFailure: (listener) => {
          fakes.failures.push(listener);
          return () => undefined;
        },
        onPluginDone: (listener) => {
          fakes.done.push(listener);
          return () => undefined;
        },
      },
    }),
    ["transcript", "composer"],
    {
      columns: options.columns ?? 140,
      rows: options.rows ?? 40,
      shellRows: true,
      ...(options.settings === undefined ? {} : { settings: options.settings }),
      before: ({ slots, actions }) => {
        slots.declare("transcript", () => <span>TRANSCRIPT</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
        if (options.withRevert !== false) {
          setPluginProviders([
            { id: "undoer", provides: [{ role: "hunk-revert", command: "undo-hunk" }] },
          ]);
          actions.register({
            id: commandActionId("undoer", "undo-hunk"),
            title: "revert",
            run: (argument) => void fakes.reverts.push(argument ?? ""),
          });
        } else setPluginProviders([]);
        actions.register({
          id: PANES_NVIM,
          title: "nvim",
          run: (argument) => void fakes.editors.push(argument ?? ""),
        });
      },
    },
  );
  m.client.switchSession("s1");
  m.emit({
    type: "message.started",
    sessionId: "s1",
    seq: 1,
    messageId: "m1",
    role: "assistant",
  });
  for (const [id, input] of edits) m.emit(...edit(id, input));
  await m.settle();
  const keys = async (text: string): Promise<void> => {
    await m.view.user.keyboard(text);
    await sleep(0);
    await m.settle();
  };
  const open = async (path?: string): Promise<void> => {
    await m.actions.run(CHANGES_REVIEW_OPEN, path);
    await m.settle();
  };
  const flat = (): string => m.view.frame().replaceAll(/\s+/gu, " ");
  const draft = (): string => selectDraft(m.client.get(), "s1");
  const unmount = async (): Promise<void> => {
    copySink.current = undefined;
    setPluginProviders([]);
    await m.view.unmount();
  };
  return { ...m, fakes, keys, open, flat, draft, unmount };
}

export type MountedReview = Awaited<ReturnType<typeof mountReview>>;
