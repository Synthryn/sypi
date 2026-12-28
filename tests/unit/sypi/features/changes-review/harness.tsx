import { setTimeout as sleep } from "node:timers/promises";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { PANES_NVIM } from "../../../../../apps/sypi/src/features/panes/model.ts";
import { mountFeature } from "../testing.tsx";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { CHANGES_REVIEW_OPEN } from "../../../../../apps/sypi/src/features/changes-review/ids.ts";
import { changesReviewFeature } from "../../../../../apps/sypi/src/features/changes-review/index.tsx";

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
  readonly annotated: string[];
  readonly editors: string[];
  readonly copied: string[];
  readonly notes: string[];
}

export async function mountReview(
  edits: readonly (readonly [string, object])[],
  options: {
    readonly settings?: Record<string, Record<string, unknown>>;
    readonly files?: Readonly<Record<string, string>>;
    readonly columns?: number;
    readonly rows?: number;
    readonly annotate?: boolean;
    /** The SyPi home the page keeps its marks in. */
    readonly home?: string;
  } = {},
) {
  const fakes: Fakes = { annotated: [], editors: [], copied: [], notes: [] };
  const workspace = mkdtempSync(join(tmpdir(), "review-"));
  for (const [name, text] of Object.entries(options.files ?? {})) {
    mkdirSync(dirname(join(workspace, name)), { recursive: true });
    writeFileSync(join(workspace, name), text);
  }
  copySink.current = (text) => void fakes.copied.push(text);
  const m = await mountFeature(
    changesReviewFeature(options.home === undefined ? {} : { home: options.home }),
    ["transcript", "composer"],
    {
      columns: options.columns ?? 140,
      rows: options.rows ?? 40,
      shellRows: true,
      workspace,
      ...(options.settings === undefined ? {} : { settings: options.settings }),
      before: ({ slots, actions }) => {
        slots.declare("transcript", () => <span>TRANSCRIPT</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
        if (options.annotate === true) {
          actions.register({
            id: "annotate.add",
            title: "annotate",
            palette: false,
            run: (argument) => void fakes.annotated.push(argument ?? ""),
          });
          actions.register({
            id: "annotate.note",
            title: "note",
            palette: false,
            run: (argument) => void fakes.notes.push(argument ?? ""),
          });
        }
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
    await m.view.unmount();
    rmSync(workspace, { recursive: true, force: true });
  };
  const file = (name: string): string => readFileSync(join(workspace, name), "utf8");
  const write = (name: string, text: string): void => writeFileSync(join(workspace, name), text);
  return { ...m, fakes, keys, open, flat, draft, unmount, file, write };
}

export type MountedReview = Awaited<ReturnType<typeof mountReview>>;
